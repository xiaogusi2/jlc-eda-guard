#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
eprj_doctor.py —— 嘉立创EDA 专业版（LCEDA Pro / EasyEDA Pro）.eprj3 工程单文件工具

一个内核，三个动作：
    audit  审图排雷：格式完整性 / 连接关系 / 单网络 / 悬空脚 / 位号 / BOM 可采购性 / SCH↔PCB 一致性
    eco    原理图与 PCB 的网络漂移比对，可 --apply 直接把 PCB 焊盘网络改回与原理图一致
    bom    物料表提取 + 结构化降本建议（合并重复料 / 缺料号 / 封装不统一）

设计原则：零第三方依赖、只读文件、写入必留备份、所有功能共用同一套解析 / 建模代码。
用法：
    python eprj_doctor.py audit 工程.eprj3
    python eprj_doctor.py eco   工程.eprj3
    python eprj_doctor.py bom   工程.eprj3 --csv bom.csv
    python eprj_doctor.py dump  工程.eprj3 --doc SCH_PAGE      # 调试：看某个文档的原始记录
"""

import argparse
import io
import json
import math
import os
import shutil
import subprocess
import sys
from collections import Counter, defaultdict
from datetime import datetime

SEP = '||'
EPS = 0.6            # 坐标合并容差（单位 0.01 inch，约 0.15mm）
ENC = 'utf-8'
ERR = 'surrogateescape'   # 无损往返：无法解码的字节原样保留，写回不会破坏原文件

# ----------------------------------------------------------------------------
# 0. 终端着色
# ----------------------------------------------------------------------------
class C:
    on = sys.stdout.isatty() and os.environ.get('NO_COLOR') is None
    R = '\033[31m' if on else ''
    G = '\033[32m' if on else ''
    Y = '\033[33m' if on else ''
    B = '\033[36m' if on else ''
    D = '\033[90m' if on else ''
    W = '\033[1m' if on else ''
    N = '\033[0m' if on else ''


# ----------------------------------------------------------------------------
# 1. 内核：记录流解析
# ----------------------------------------------------------------------------
class Atom:
    """一行记录：{"type","ticket","id"}||{载荷}|"""
    __slots__ = ('idx', 'raw', 'head', 'payload', 'type', 'id', 'ok')

    def __init__(self, idx, raw, head, payload, ok):
        self.idx = idx
        self.raw = raw
        self.head = head or {}
        self.payload = payload if payload is not None else {}
        self.type = self.head.get('type')
        self.id = self.head.get('id')
        self.ok = ok

    def __repr__(self):
        return '<%s %s>' % (self.type, self.id)


class Doc:
    """一个文档：以 DOCHEAD 开头（DOCHEAD 之前的记录归入匿名文档）"""
    __slots__ = ('doctype', 'uuid', 'atoms', 'source')

    def __init__(self, doctype, uuid, source):
        self.doctype = doctype
        self.uuid = uuid
        self.atoms = []
        self.source = source

    def of(self, *types):
        return [a for a in self.atoms if a.type in types]

    def __repr__(self):
        return '<Doc %s %s atoms=%d>' % (self.doctype, self.uuid, len(self.atoms))


def parse_file(path):
    """解析一个 eprj3 源文件，返回 (文档列表, 行文本列表, 编码)"""
    with open(path, 'rb') as f:
        blob = f.read()
    text = blob.decode(ENC, ERR)
    if text.startswith('\ufeff'):      # 别的工具存出来的 UTF-8 BOM，会让第一行 JSON 解析失败
        text = text[1:]
    lines = text.split('\n')

    docs, cur, stray = [], None, []
    for i, line in enumerate(lines):
        raw = line.rstrip('\r')
        if not raw.strip():
            continue
        if SEP not in raw:
            stray.append((i, raw, None, None, False))
            continue
        head_s, body_s = raw.split(SEP, 1)
        body_s = body_s.rstrip()
        if body_s.endswith('|'):
            body_s = body_s[:-1]
        try:
            head = json.loads(head_s)
        except Exception:
            stray.append((i, raw, None, None, False))
            continue
        try:
            payload = json.loads(body_s) if body_s.strip() else {}
        except Exception:
            payload = None
        atom = (i, raw, head, payload, payload is not None)

        if head.get('type') == 'DOCHEAD':
            cur = Doc(payload.get('docType') if payload else None,
                      payload.get('uuid') if payload else None, path)
            docs.append(cur)
            cur.atoms.append(Atom(*atom))
        elif cur is not None:
            cur.atoms.append(Atom(*atom))
        else:
            stray.append(atom)

    if stray:
        d = Doc('UNKNOWN', None, path)
        d.atoms = [Atom(*a) for a in stray]
        docs.insert(0, d)
    return docs, lines


# ----------------------------------------------------------------------------
# 2. 内核：几何与符号
# ----------------------------------------------------------------------------
def xform(cx, cy, rot, mirror, px, py):
    """符号局部坐标 → 图页坐标（Y 向上，旋转为逆时针度数）"""
    if mirror:
        px = -px
    a = math.radians(rot or 0.0)
    ca, sa = math.cos(a), math.sin(a)
    return (cx + px * ca - py * sa, cy + px * sa + py * ca)


def qpt(p):
    return (round(p[0] * 2.0) / 2.0, round(p[1] * 2.0) / 2.0)


def point_on_segment(p, x1, y1, x2, y2, eps=EPS):
    dx, dy = x2 - x1, y2 - y1
    L2 = dx * dx + dy * dy
    if L2 < 1e-9:
        return math.hypot(p[0] - x1, p[1] - y1) <= eps
    t = ((p[0] - x1) * dx + (p[1] - y1) * dy) / L2
    if t < -0.001 or t > 1.001:
        return False
    px, py = x1 + t * dx, y1 + t * dy
    return math.hypot(p[0] - px, p[1] - py) <= eps


class SymbolPin:
    __slots__ = ('number', 'name', 'etype', 'x', 'y', 'unit')

    def __init__(self, number, name, etype, x, y, unit):
        self.number, self.name, self.etype = number, name, etype
        self.x, self.y, self.unit = x, y, unit


def attr_map(doc, parent_id):
    """取某个宿主（parentId）下的属性字典"""
    out = defaultdict(list)
    for a in doc.atoms:
        if a.type != 'ATTR' or not a.payload:
            continue
        out[a.payload.get('parentId')].append(a.payload)
    return out


def symbol_pins(doc):
    """从 SYMBOL 文档提取引脚：位置 / 编号 / 名称 / 类型"""
    amap = attr_map(doc, None)
    pins = []
    for a in doc.atoms:
        if a.type != 'PIN' or not a.payload:
            continue
        al = amap.get(a.id, [])
        d = {x.get('key'): x.get('value') for x in al}
        pins.append(SymbolPin(
            str(d.get('Pin Number') or '').strip(),
            str(d.get('Pin Name') or '').strip(),
            str(d.get('Pin Type') or '').strip(),
            float(a.payload.get('x') or 0.0),
            float(a.payload.get('y') or 0.0),
            str(a.payload.get('partId') or ''),
        ))
    return pins


def meta_of(doc):
    for a in doc.atoms:
        if a.type == 'META' and a.payload:
            return a.payload
    return {}


# ----------------------------------------------------------------------------
# 3. 内核：工程装载
# ----------------------------------------------------------------------------
class Project:
    def __init__(self, path):
        p = os.path.abspath(path)
        if os.path.isfile(p):
            low = p.lower()
            if low.endswith(('.eprj', '.eprj2', '.epro')):
                raise SystemExit('这是旧版单文件工程（%s）。本工具只处理专业版 .eprj3 文件夹：\n'
                                 '  在嘉立创EDA 里「文件 → 另存为」专业版工程，或直接指向 .eprj3 目录。'
                                 % os.path.basename(p))
            if not low.endswith('.eprj3'):
                raise SystemExit('不是 .eprj3 工程文件：%s' % p)
            manifest, root = p, os.path.dirname(p)
        elif os.path.isdir(p):
            pick = None
            for c in sorted(os.listdir(p)):
                fp = os.path.join(p, c)
                if c.lower().endswith('.eprj3') and os.path.isfile(fp):
                    pick = fp
                    break
            if pick:
                manifest, root = pick, p
            elif os.path.basename(p).lower().endswith('.eprj3'):
                # 传进来的就是工程文件夹本身（里面有 sch/、pcb/），清单文件可以缺失
                manifest, root = os.path.join(p, os.path.basename(p)), p
            else:
                raise SystemExit('目录里没有 .eprj3：%s\n'
                                 '  用法：python eprj_doctor.py audit <工程文件夹 | 里面的 .eprj3 文件>' % p)
        else:
            raise SystemExit('工程不存在：%s' % p)

        self.manifest = manifest
        self.root = root
        self.name = os.path.splitext(os.path.basename(manifest))[0]
        try:
            with open(manifest, 'r', encoding=ENC, errors=ERR) as f:
                self.info = json.load(f)
        except Exception:
            self.info = {}

        self.pages = []       # SCH_PAGE 文档
        self.pcbs = []        # PCB 文档
        self.symbols = {}
        self.devices = {}
        self.footprints = {}
        self.files = []

        self.srcs = self._walk()
        for path in self.srcs:
            docs, _ = parse_file(path)
            for d in docs:
                if d.doctype == 'SYMBOL':
                    self.symbols[d.uuid] = d
                elif d.doctype == 'DEVICE':
                    self.devices[d.uuid] = d
                elif d.doctype == 'FOOTPRINT':
                    self.footprints[d.uuid] = d
                elif d.doctype == 'SCH_PAGE':
                    self.pages.append(d)
                elif d.doctype == 'PCB':
                    self.pcbs.append(d)

    def _walk(self):
        out = []
        for sub in ('sch', 'pcb', ''):
            base = os.path.join(self.root, sub) if sub else self.root
            if not os.path.isdir(base):
                continue
            for dirpath, _dirs, files in os.walk(base):
                for fn in files:
                    low = fn.lower()
                    if low.endswith('.esch2') or low.endswith('.epcb2'):
                        fp = os.path.join(dirpath, fn)
                        if fp not in out:
                            out.append(fp)
        return out

    def page_files(self):
        return sorted({d.source for d in self.pages} | {d.source for d in self.pcbs})


# ----------------------------------------------------------------------------
# 4. 内核：原理图网表
# ----------------------------------------------------------------------------
class CompInst:
    __slots__ = ('cid', 'designator', 'name', 'value', 'footprint', 'lcsc', 'desc',
                 'x', 'y', 'rot', 'mirror', 'attrs', 'symbol_uuid', 'device_uuid',
                 'part_id', 'in_bom', 'doc', 'multi_part')

    def __init__(self, cid, p, amap, doc):
        self.cid, self.doc = cid, doc
        self.attrs = {}
        for a in amap.get(cid, []):
            self.attrs[a.get('key')] = a.get('value')
        self.designator = str(self.attrs.get('Designator') or '').strip()
        self.name = str(self.attrs.get('Name') or '').strip()
        self.value = str(self.attrs.get('Value') or '').strip()
        self.footprint = str(self.attrs.get('Footprint') or '').strip()
        self.lcsc = str(self.attrs.get('LCSC Part Name') or '').strip()
        self.desc = str(self.attrs.get('Description') or '').strip()
        self.symbol_uuid = str(self.attrs.get('Symbol') or '').strip()
        self.device_uuid = str(self.attrs.get('Device') or '').strip()
        self.multi_part = str(self.attrs.get('Multi-Part Group') or '').strip()
        self.part_id = str(p.get('partId') or '').strip()
        self.in_bom = str(self.attrs.get('Add into BOM') or 'yes').strip().lower()
        self.x = float(p.get('x') or 0.0)
        self.y = float(p.get('y') or 0.0)
        self.rot = float(p.get('rotation') or 0.0)
        self.mirror = bool(p.get('isMirror'))

    @property
    def is_power_port(self):
        return (not self.designator) and bool(self.name)

    @property
    def label(self):
        return self.designator or self.name or ('@' + str(self.cid))


class Netlist:
    """一页原理图的连接关系"""

    def __init__(self, doc, project):
        self.doc = doc
        self.project = project
        self.comps = []
        self.segments = []       # (x1,y1,x2,y2, group_id)
        self.group_net = {}      # wire/bus 组 id → NET 名
        self.pins = []           # (comp, SymbolPin, gx, gy)
        self.nc_points = []      # 显式 NO_CONNECT 的位置
        self.conflicts = []      # 同一簇上出现多个网络名（短路/标签冲突）
        self._build()

    def _build(self):
        doc = self.doc
        amap = defaultdict(list)
        for a in doc.atoms:
            if a.type == 'ATTR' and a.payload:
                amap[a.payload.get('parentId')].append(a.payload)
        self.amap = amap

        for a in doc.atoms:
            if a.type == 'COMPONENT' and a.payload:
                c = CompInst(a.id, a.payload, amap, doc)
                # 封装/值/料号常存在器件库里，页面上是空的 —— 回退补齐
                info = device_info(self.project, c.device_uuid)
                dattrs = info.get('attrs') or {}
                if not c.footprint:
                    c.footprint = str(dattrs.get('Footprint') or dattrs.get('Package') or '').strip()
                if not c.value:
                    c.value = str(dattrs.get('Value') or dattrs.get('Resistance')
                                  or dattrs.get('Capacitance') or '').strip()
                if not c.lcsc:
                    c.lcsc = str(dattrs.get('Supplier Part') or '').strip()
                if not c.desc:
                    c.desc = info.get('desc') or ''
                self.comps.append(c)
                sym = self.project.symbols.get(c.symbol_uuid)
                if not sym:
                    continue
                # 多部件符号：只取该实例选中的那个 PART 的引脚
                for sp in symbol_pins(sym):
                    if c.part_id and sp.unit and sp.unit != c.part_id:
                        continue
                    gx, gy = xform(c.x, c.y, c.rot, c.mirror, sp.x, sp.y)
                    self.pins.append((c, sp, gx, gy))

        for a in doc.atoms:
            if a.type == 'LINE' and a.payload and a.payload.get('lineGroup') is not None:
                p = a.payload
                self.segments.append((float(p.get('startX') or 0.0), float(p.get('startY') or 0.0),
                                      float(p.get('endX') or 0.0), float(p.get('endY') or 0.0),
                                      str(p.get('lineGroup'))))

        for pid, al in amap.items():
            for at in al:
                if str(at.get('key')) in ('NET', 'Global Net Name') and pid is not None:
                    v = str(at.get('value') or '').strip()
                    if v:
                        self.group_net[str(pid)] = v
                if str(at.get('key')) == 'NO_CONNECT' and at.get('x') is not None:
                    self.nc_points.append((float(at.get('x') or 0), float(at.get('y') or 0)))

    # -- 并查集 --
    def _uf(self):
        nseg, npin = len(self.segments), len(self.pins)
        parent = list(range(nseg + npin))

        def find(x):
            while parent[x] != x:
                parent[x] = parent[parent[x]]
                x = parent[x]
            return x

        def union(a, b):
            ra, rb = find(a), find(b)
            if ra != rb:
                parent[rb] = ra

        # 端点/引脚按坐标聚类
        buckets = defaultdict(list)
        for i, s in enumerate(self.segments):
            buckets[qpt((s[0], s[1]))].append(i)
            buckets[qpt((s[2], s[3]))].append(i)
        for j, (_c, _sp, gx, gy) in enumerate(self.pins):
            buckets[qpt((gx, gy))].append(nseg + j)
        for _pt, members in buckets.items():
            for m in members[1:]:
                union(members[0], m)

        # T 型连接：引脚或线段端点落在另一条线段中间
        allp = [(qpt((gx, gy)), nseg + j) for j, (_c, _sp, gx, gy) in enumerate(self.pins)]
        for i, s in enumerate(self.segments):
            allp.append((qpt((s[0], s[1])), i))
            allp.append((qpt((s[2], s[3])), i))
        for pt, owner in allp:
            for i, s in enumerate(self.segments):
                if i == owner:
                    continue
                if point_on_segment(pt, s[0], s[1], s[2], s[3]):
                    union(owner, i)
        return find, nseg, npin

    def nets(self):
        """返回 [{'name','segs','pins','names','groups'}]

        物理上分离、但共享同一个网络标签/电源口名字的线段，在 EDA 里本就是
        同一个网络 —— 这里按名字逻辑合并，否则会把正常画法误报成"网络被拆断"。
        """
        find, nseg, npin = self._uf()
        clusters = defaultdict(lambda: {'segs': [], 'pins': [], 'names': set()})
        for i, s in enumerate(self.segments):
            g = find(i)
            clusters[g]['segs'].append(i)
            nm = self.group_net.get(s[4])
            if nm:
                clusters[g]['names'].add(nm)
        for j, (c, sp, gx, gy) in enumerate(self.pins):
            g = find(nseg + j)
            clusters[g]['pins'].append((c, sp, gx, gy))
            if c.is_power_port:
                clusters[g]['names'].add(c.name)
        merged = {}
        order = []
        self.conflicts = []
        for g, d in clusters.items():
            names = sorted(d['names'])
            if len(names) > 1:
                self.conflicts.append(tuple(names))
            key = ('$', names[0]) if names else ('#', g)
            if key not in merged:
                merged[key] = {'name': names[0] if names else None,
                               'segs': [], 'pins': [], 'names': names, 'groups': []}
                order.append(key)
            m = merged[key]
            m['segs'] += d['segs']
            m['pins'] += d['pins']
            m['groups'].append(g)
        return [merged[k] for k in order]

    def pin_net(self):
        """(位号, 引脚号) → 网络名；同时返回引脚是否落在显式 NO_CONNECT 上"""
        m, nc = {}, set()
        for k, n in enumerate(self.nets()):
            nm = n['name'] or ('N$%d' % k)
            for c, sp, gx, gy in n['pins']:
                key = (c.designator or c.name or c.cid, sp.number)
                m[key] = nm
                for (nx, ny) in self.nc_points:
                    if math.hypot(nx - gx, ny - gy) <= 2.0:
                        nc.add(key)
        return m, nc


# ----------------------------------------------------------------------------
# 5. 内核：PCB 模型
# ----------------------------------------------------------------------------
class PcbModel:
    def __init__(self, doc):
        self.doc = doc
        self.comps = {}      # id → designator
        self.padnet = {}     # (designator, padNum) → net
        self.nets = set()
        amap = defaultdict(list)
        for a in doc.atoms:
            if a.type == 'ATTR' and a.payload:
                amap[a.payload.get('parentId')].append(a.payload)

        for a in doc.atoms:
            if a.type != 'COMPONENT' or not a.payload:
                continue
            des = ''
            for at in amap.get(a.id, []):
                if str(at.get('key')) == 'Designator':
                    des = str(at.get('value') or '').strip()
            if not des:
                des = str((a.payload.get('attrs') or {}).get('Designator') or '').strip()
            self.comps[a.id] = des

        for a in doc.atoms:
            if a.type == 'NET':
                nid = a.id
                if isinstance(nid, list) and len(nid) >= 2:
                    self.nets.add(str(nid[1]))

        for a in doc.atoms:
            if a.type != 'PAD_NET' or not a.payload:
                continue
            nid = a.id
            if not (isinstance(nid, list) and len(nid) >= 3):
                continue
            comp = str(nid[1])
            pad = str(nid[2])
            net = str(a.payload.get('padNet') or '').strip()
            des = self.comps.get(comp, '?')
            self.padnet[(des, pad)] = net
            if net:
                self.nets.add(net)


# ----------------------------------------------------------------------------
# 6. 内核：BOM
# ----------------------------------------------------------------------------
def device_info(project, uuid):
    d = project.devices.get(uuid)
    if not d:
        return {}
    m = meta_of(d)
    attrs = m.get('attributes') or {}
    return {'title': m.get('title') or '', 'attrs': attrs,
            'lcsc': str(attrs.get('Supplier Part') or attrs.get('LCSC Part') or '').strip(),
            'desc': str(m.get('description') or '').strip()}


def fp_name(project, val):
    """页面上的 Footprint 属性存的是封装文档 uuid，换成人类可读的封装名"""
    if not val:
        return ''
    d = project.footprints.get(val)
    if d:
        m = meta_of(d)
        return (m.get('title') or m.get('name') or '').strip() or val
    return val


def build_bom(project):
    rows = []
    seen = set()
    for page in project.pages:
        nl = Netlist(page, project)
        for c in nl.comps:
            if not c.designator:
                continue
            if c.designator in seen:
                continue        # 多部件符号（U3A/U3B）在 BOM 里只算一颗
            seen.add(c.designator)
            info = device_info(project, str(c.attrs.get('Device') or ''))
            dattrs = info.get('attrs') or {}
            rows.append({
                'designator': c.designator,
                'device': info.get('title') or c.name or '',
                'value': c.value or str(dattrs.get('Value') or ''),
                'footprint': fp_name(project, c.footprint),
                'lcsc': (str(dattrs.get('Supplier Part') or '').strip()
                         or (c.lcsc if re.match(r'^C\d+$', c.lcsc) else '')),
                'desc': c.desc or info.get('desc') or '',
                'in_bom': c.in_bom not in ('no', 'false', '0'),
                'page': meta_of(page).get('title') or '',
            })
    return rows


# ----------------------------------------------------------------------------
# 7. 报表
# ----------------------------------------------------------------------------
class Report:
    def __init__(self):
        self.items = []

    def add(self, sev, code, msg, where=''):
        self.items.append({'sev': sev, 'code': code, 'msg': msg, 'where': where})

    def count(self, sev):
        return sum(1 for i in self.items if i['sev'] == sev)

    def emit(self, title):
        order = {'ERROR': 0, 'WARN': 1, 'INFO': 2}
        color = {'ERROR': C.R, 'WARN': C.Y, 'INFO': C.D}
        print('\n%s%s%s' % (C.W, title, C.N))
        print(C.D + '─' * 64 + C.N)
        if not self.items:
            print(C.G + '  未发现问题。' + C.N)
            return
        for it in sorted(self.items, key=lambda x: (order[x['sev']], x['code'])):
            tag = '%s[%-5s]%s' % (color[it['sev']], it['sev'], C.N)
            where = ('%s%s%s ' % (C.D, it['where'], C.N)) if it['where'] else ''
            print('  %s %s%s(%s)%s %s' % (tag, where, C.D, it['code'], C.N, it['msg']))
        print(C.D + '─' * 64 + C.N)
        print('  合计  %sERROR %d%s   %sWARN %d%s   INFO %d' % (
            C.R, self.count('ERROR'), C.N, C.Y, self.count('WARN'), C.N, self.count('INFO')))


# ----------------------------------------------------------------------------
# 8. 动作一：audit
# ----------------------------------------------------------------------------
def do_audit(args):
    prj = Project(args.project)
    rep = Report()

    n_pages = len(prj.pages)
    n_comps = 0
    all_des = Counter()
    des_parts = {}
    pin_total = pin_connected = 0
    sch_pin_net = {}

    for page in prj.pages:
        pname = meta_of(page).get('title') or os.path.basename(page.source)
        nl = Netlist(page, prj)
        n_comps += len(nl.comps)

        # 8.1 悬空引用（复合 id 形如 "宿主id-局部id"，按前缀认宿主）
        ids = {a.id for a in page.atoms if a.id is not None}
        def host_ok(v):
            if v in ids:
                return True
            if '-' in v:
                head = v.rsplit('-', 1)[0]
                return head in ids or head.rsplit('-', 1)[0] in ids
            return False
        for a in page.atoms:
            p = a.payload or {}
            for f in ('parentId', 'lineGroup', 'partId'):
                v = p.get(f)
                if isinstance(v, str) and v and not host_ok(v) and a.type in ('ATTR', 'LINE', 'PIN'):
                    if f == 'partId' and a.type != 'PIN':
                        continue
                    rep.add('WARN', 'A-REF', '%s 的 %s=%s 找不到宿主' % (a.type, f, v), pname)
                    break

        # 8.2 网络
        nets = nl.nets()
        for pair in nl.conflicts:
            rep.add('ERROR', 'A-SHORT', '同一网络上出现多个网络名：%s' % ' / '.join(pair), pname)
        for n in nets:
            if not n['names']:
                rep.add('INFO', 'A-UNNAMED', '有一段导线没有任何网络名（自动 N$ 网络）', pname)

        # 8.3 引脚
        pinmap, ncset = nl.pin_net()
        sch_pin_net.update({(pname,) + k: v for k, v in pinmap.items()})
        for n in nets:
            if len(n['pins']) == 1:
                c, sp, gx, gy = n['pins'][0]
                if (c.designator or c.name or c.cid, sp.number) in ncset:
                    continue
                rep.add('WARN', 'A-1PIN', '网络 %s 只有 1 个引脚（%s.%s / %s）'
                        % (n['name'] or 'N$', c.label, sp.number, sp.name), pname)
            for c, sp, gx, gy in n['pins']:
                pin_total += 1
                if len(n['pins']) > 1 or n['segs']:
                    pin_connected += 1
                else:
                    if (c.designator or c.name or c.cid, sp.number) in ncset:
                        continue
                    if sp.etype in ('NC',):
                        continue
                    rep.add('WARN', 'A-FLOAT', '引脚悬空：%s.%s (%s)' % (c.label, sp.number, sp.name), pname)

        # 8.4 位号 / 器件
        for c in nl.comps:
            if c.designator:
                all_des[c.designator] += 1
                des_parts.setdefault(c.designator, set()).add((c.device_uuid, c.part_id))
            elif not c.is_power_port:
                rep.add('WARN', 'A-NODES', '元件 %s 没有位号' % c.cid, pname)
            if c.designator and not c.footprint:
                rep.add('WARN', 'A-NOFP', '%s 没有指定封装' % c.designator, pname)
            if c.designator and c.symbol_uuid and c.symbol_uuid not in prj.symbols:
                rep.add('ERROR', 'A-NOSYM', '%s 的符号 %s 未随工程保存' % (c.designator, c.symbol_uuid), pname)

    for des, n in all_des.items():
        if n > 1:
            parts = des_parts.get(des, set())
            if len(parts) > 1:
                rep.add('INFO', 'A-MPART', '位号 %s 出现 %d 次（多部件符号的各 PART，正常）' % (des, n))
            else:
                rep.add('ERROR', 'A-DUP', '位号 %s 重复 %d 次' % (des, n))

    # 8.5 SCH ↔ PCB 一致性
    pcb = None
    for d in prj.pcbs:
        pcb = PcbModel(d)
        break
    if pcb is None:
        rep.add('WARN', 'A-NOPCB', '工程里没有 PCB 文档（还没转 PCB）')
    else:
        sch_des = {d for d in all_des}
        pcb_des = {d for d in pcb.comps.values() if d}
        miss = sch_des - pcb_des
        extra = pcb_des - sch_des
        if miss:
            rep.add('ERROR', 'A-PCB-MISS', '原理图有、PCB 没有的位号：%s' % ', '.join(sorted(miss)))
        if extra:
            rep.add('WARN', 'A-PCB-EXTRA', 'PCB 有、原理图没有的位号：%s' % ', '.join(sorted(extra)))

        # 网络名一致性（按 位号+焊盘号）
        drift = []
        for key, snet in sch_pin_net.items():
            pname, des, pin = key
            if (des, pin) not in pcb.padnet:
                continue
            pnet = pcb.padnet[(des, pin)]
            s = snet if not str(snet).startswith('N$') else ''
            if s != pnet:
                drift.append((des, pin, s, pnet))
        if drift:
            rep.add('WARN', 'A-NETDRIFT', '%d 个焊盘网络与原理图不符（用 eco 命令看明细）' % len(drift))

        # 未布线的网络
        unrouted = [n for n in pcb.nets if n and n not in ('GND', '')]
        if unrouted and not args.no_routing_check:
            rep.add('INFO', 'A-NET', 'PCB 网络数 %d' % len(pcb.nets))

    # 8.6 BOM
    bom = build_bom(prj)
    for r in bom:
        if not r['lcsc']:
            rep.add('WARN', 'A-NOLCSC', '%s（%s）没有立创料号，报价/下单会漏' %
                    (r['designator'], r['device'] or r['value'] or '?'))
        if not r['in_bom']:
            continue
        if not r['value'] and not r['device']:
            rep.add('WARN', 'A-NOVAL', '%s 没有值也没有器件名' % r['designator'])

    # 8.7 格式
    bad_payload = 0
    for path in prj.srcs:
        docs, _ = parse_file(path)
        has_page = False
        for d in docs:
            if d.doctype in ('SCH_PAGE', 'PCB'):
                has_page = True
            for a in d.atoms:
                if not a.ok:
                    bad_payload += 1
                    rep.add('ERROR', 'A-FMT', '%s 第 %d 行载荷不是合法 JSON（%s）'
                            % (os.path.basename(path), a.idx + 1, a.type))
        if docs and not has_page:
            rep.add('WARN', 'A-NOPAGE', '%s 里没有图页/PCB 文档（文件可能被截断）'
                    % os.path.basename(path))
    if not bad_payload:
        rep.add('INFO', 'A-FMT', '记录流结构正常（%d 个文件）' % len(prj.page_files()))

    if pin_total and pin_connected / pin_total < 0.5:
        rep.add('WARN', 'A-GEOM', '引脚连接率只有 %.0f%%，符号坐标变换可能不匹配本工程'
                % (100.0 * pin_connected / pin_total))

    if args.cli:
        run_cli_validate(prj, rep)

    print('\n%s%s  ·  .eprj3 体检%s' % (C.W, prj.name, C.N))
    print('%s  文件 %d 个｜原理图 %d 页｜PCB %d 块｜符号 %d｜器件 %d｜封装 %d｜元件 %d'
          % (C.D, len(prj.page_files()), n_pages, len(prj.pcbs), len(prj.symbols),
             len(prj.devices), len(prj.footprints), n_comps) + C.N)
    rep.emit('审图结果')

    if args.json:
        with open(args.json, 'w', encoding='utf-8') as f:
            json.dump({'project': prj.name, 'items': rep.items}, f, ensure_ascii=False, indent=1)
        print(C.D + '  JSON → %s' % args.json + C.N)

    return 1 if rep.count('ERROR') else 0


def _find_cli():
    """找嘉立创EDA 的 lceda-pro.exe：环境变量 → PATH → 常见安装目录"""
    cands = []
    if os.environ.get('LCEDA_CLI'):
        cands.append(os.environ['LCEDA_CLI'])
    w = shutil.which('lceda-pro')
    if w:
        cands.append(w)
    cands += [r'E:\CloudDownloads\lceda-pro\lceda-pro.exe',
              r'D:\lceda-pro\lceda-pro.exe',
              r'C:\Program Files\lceda-pro\lceda-pro.exe']
    for root in (os.path.join(os.environ.get('LOCALAPPDATA') or '', 'Programs'), 'E:\\', 'D:\\'):
        if not root or not os.path.isdir(root):
            continue
        depth0 = root.rstrip('\\').count('\\')
        for dp, dns, fns in os.walk(root):
            if dp.count('\\') - depth0 > 2:
                dns[:] = []
                continue
            if 'lceda-pro.exe' in fns:
                cands.append(os.path.join(dp, 'lceda-pro.exe'))
                break
    for c in cands:
        if c and os.path.isfile(c):
            return c
    return None


# 这几类 schema 抱怨在嘉立创官方示例文件里同样存在，属校验器比自家文件更严，不该当错误刷屏
_BENIGN_FIELDS = {'snapXSize', 'snapYSize', 'source'}


def run_cli_validate(prj, rep):
    """可选：调用编辑器自带的 format validate 做结构校验（--cli 开启）"""
    exe = _find_cli()
    if not exe:
        rep.add('WARN', 'A-CLI', '没找到 lceda-pro.exe，跳过官方校验；'
                '可用环境变量 LCEDA_CLI 指定路径')
        return
    for path in prj.page_files():
        try:
            out = subprocess.run([exe, 'format', 'validate', '--file', path],
                                 capture_output=True, timeout=180)
            j = json.loads(out.stdout.decode('utf-8', 'replace'))
            probs = (j.get('value') or {}).get('problems') or []
        except Exception as e:
            rep.add('WARN', 'A-CLI', 'format validate 调用失败：%s' % e)
            continue
        agg = {}
        for p in probs:
            k = (str(p.get('code')), str(p.get('field') or ''), str(p.get('message'))[:90])
            agg[k] = agg.get(k, 0) + 1
        for (code, field, msg), n in sorted(agg.items()):
            benign = code == 'REF_UNVERIFIABLE' or (code == 'SCHEMA_REQUIRED' and field in _BENIGN_FIELDS)
            sev = 'INFO' if benign or str(p.get('severity')).upper() != 'ERROR' else 'ERROR'
            note = '（官方示例文件同样如此，不影响打开）' if benign else ''
            rep.add(sev, 'A-SCHEMA', '%s%s%s' % (msg, ('×%d 处' % n) if n > 1 else '', note),
                    os.path.basename(path))


# ----------------------------------------------------------------------------
# 9. 动作二：eco
# ----------------------------------------------------------------------------
def _set_json_value(raw, old, new, key='value'):
    """只替换记录载荷里的某个字符串字段，其余字节保持原样（不重新序列化）"""
    for sp in ('', ' '):
        needle = '"%s":%s%s' % (key, sp, json.dumps(old, ensure_ascii=False))
        if needle in raw:
            repl = '"%s":%s%s' % (key, sp, json.dumps(new, ensure_ascii=False))
            return raw.replace(needle, repl, 1)
    return None


def _commit(changes, title):
    """changes: [(path, line_idx, new_line, 人话)]，按文件分组写回并备份"""
    if not changes:
        return 0
    by_path = defaultdict(list)
    for path, idx, line, human in changes:
        by_path[path].append((idx, line, human))
    total = 0
    for path, items in by_path.items():
        _docs, lines = parse_file(path)
        backup = '%s.bak.%s' % (path, datetime.now().strftime('%Y%m%d%H%M%S%f'))
        shutil.copy2(path, backup)
        for idx, line, human in items:
            lines[idx] = line
            print('  %s改%s %s' % (C.G, C.N, human))
        with open(path, 'wb') as f:
            f.write('\n'.join(lines).encode(ENC, ERR))
        print(C.G + '  已写回 %s（备份 %s）' % (path, os.path.basename(backup)) + C.N)
        total += len(items)
    print(C.G + '\n  %s：共 %d 处。建议随后跑 audit + bom 复核。' % (title, total) + C.N)
    return total


def _eco_part(prj, args):
    des = args.des.strip()
    targets = []
    for page in prj.pages:
        amap = defaultdict(list)
        comps = []
        for a in page.atoms:
            if a.type == 'ATTR' and a.payload:
                amap[a.payload.get('parentId')].append(a)
            elif a.type == 'COMPONENT' and a.payload:
                comps.append(a.id)
        for cid in comps:
            at = {}
            for a in amap.get(cid, []):
                at[a.payload.get('key')] = a
            ref = at.get('Designator')
            if ref is not None and str(ref.payload.get('value') or '') == des:
                targets.append((page, cid, at))
    if not targets:
        raise SystemExit('没找到位号 %s' % des)

    fpv = args.fp
    if fpv:
        fpv = fpv.strip()
        if fpv not in prj.footprints:
            hit = [u for u, d in prj.footprints.items()
                   if (meta_of(d).get('title') or '') == fpv]
            if not hit:
                raise SystemExit('封装「%s」不在本工程封装库里，先在编辑器里把封装加进来' % fpv)
            fpv = hit[0]

    wanted = [('Value', args.value), ('Footprint', fpv), ('LCSC Part Name', args.lcsc)]
    wanted = [(k, v) for k, v in wanted if v is not None]
    if not wanted:
        raise SystemExit('没什么要改的：给 --value / --fp / --lcsc')

    changes, skip = [], []
    for page, cid, at in targets:
        for key, newval in wanted:
            a = at.get(key)
            if a is None:
                skip.append('%s 页面上没有 %s 属性（需在编辑器里加）' % (des, key))
                continue
            old = str(a.payload.get('value') or '')
            if old == str(newval):
                continue
            line = _set_json_value(a.raw, old, newval)
            if not line:
                skip.append('%s.%s 记录格式不认识，跳过' % (des, key))
                continue
            shown = newval if key != 'Footprint' else (meta_of(prj.footprints[newval]).get('title') or newval)
            changes.append((page.source, a.idx, line, '%s %s: %s → %s' % (des, key, old or '(空)', shown)))

    print('\n%s%s  ·  ECO 器件改写%s' % (C.W, prj.name, C.N))
    print('%s  位号 %s（%d 个实例）%s' % (C.D, des, len(targets), C.N))
    if not changes and not skip:
        print(C.G + '  目标值已经一致，无需改动。' + C.N)
        return 0
    for _, _, _, human in changes:
        print('  %s计划%s %s' % (C.Y, C.N, human))
    for s in skip:
        print('  %s跳过%s %s' % (C.R, C.N, s))
    if not args.apply:
        print('\n  加 --apply 写盘（自动备份）。')
        return 0
    _commit(changes, '器件改写')
    return 0


def _eco_rename(prj, args):
    old, new = args.net_from.strip(), args.net_to.strip()
    if old == new:
        raise SystemExit('新旧网络名相同')
    changes = []
    for page in prj.pages:
        # 电源口（GND / VCC / +5V 这类符号）没有 Designator，网络名存在 Name 属性里，
        # 只改 NET 标签会留下"同一张网两个名字"的假短路
        with_des = set()
        for a0 in page.atoms:
            if a0.type == 'ATTR' and a0.payload and a0.payload.get('key') == 'Designator':
                with_des.add(a0.payload.get('parentId'))
        for a in page.atoms:
            if a.type != 'ATTR' or not a.payload:
                continue
            key = a.payload.get('key')
            if key not in ('NET', 'Global Net Name', 'Name'):
                continue
            if str(a.payload.get('value') or '') != old:
                continue
            if key == 'Name' and a.payload.get('parentId') in with_des:
                continue
            line = _set_json_value(a.raw, old, new)
            if line:
                changes.append((page.source, a.idx, line, '原理图 %s %s → %s' % (key, old, new)))

    print('\n%s%s  ·  ECO 网络改名%s' % (C.W, prj.name, C.N))
    print('%s  %s → %s%s' % (C.D, old, new, C.N))
    if not changes:
        print(C.R + '  原理图里没找到网络 %s（注意大小写）。' % old + C.N)
        return 0

    if args.apply:
        esc_old = json.dumps(['NET', old], separators=(',', ':')).replace('"', '\\"')
        esc_new = json.dumps(['NET', new], separators=(',', ':')).replace('"', '\\"')
        for doc in prj.pcbs:
            for a in doc.atoms:
                if not a.payload:
                    continue
                line, why = None, ''
                if a.type == 'PAD_NET' and str(a.payload.get('padNet') or '') == old:
                    line, why = _set_json_value(a.raw, old, new, 'padNet'), 'PCB 焊盘网络'
                elif str(a.payload.get('netName') or '') == old:
                    # 走线 / 泪滴 / 铺铜 / 过孔：网络名存在 netName 字段，不改会变成幽灵网络
                    line, why = _set_json_value(a.raw, old, new, 'netName'), 'PCB %s 网络' % a.type
                # 网络定义和 DRC 规则选择器把名字嵌在 id 里：["NET","VCC_IN"]
                if (line or a.raw).find(esc_old) >= 0:
                    line = (line or a.raw).replace(esc_old, esc_new)
                    why = (why + ' + 引用').strip() or 'PCB %s 引用' % a.type
                if line:
                    changes.append((doc.source, a.idx, line, '%s %s → %s' % (why, old, new)))

    print('  影响 %d 条记录。' % len(changes))
    if not args.apply:
        print('\n  加 --apply 写盘（自动备份）。')
        return 0
    _commit(changes, '网络改名')
    return 0


def do_eco(args):
    prj = Project(args.project)
    if args.net_from or args.net_to:
        if not (args.net_from and args.net_to):
            raise SystemExit('--net-from 和 --net-to 必须一起给')
        return _eco_rename(prj, args)
    if args.des:
        return _eco_part(prj, args)
    return _eco_sync(args)


def _eco_sync(args):
    prj = Project(args.project)
    if not prj.pcbs:
        raise SystemExit('工程里没有 PCB，无法做 ECO')

    sch = {}
    for page in prj.pages:
        nl = Netlist(page, prj)
        m, _nc = nl.pin_net()
        for (des, pin), net in m.items():
            if str(net).startswith('N$'):
                net = ''
            sch[(des, pin)] = net

    pcb = PcbModel(prj.pcbs[0])
    rows = []
    for key, pnet in pcb.padnet.items():
        snet = sch.get(key, None)
        if snet is None:
            continue
        if snet != pnet:
            rows.append((key[0], key[1], snet, pnet))

    print('\n%s%s  ·  原理图 → PCB 网络漂移%s' % (C.W, prj.name, C.N))
    print('%s  比对基准：原理图网表 %d 个引脚 ｜ PCB 焊盘 %d 个%s'
          % (C.D, len(sch), len(pcb.padnet), C.N))
    if not rows:
        print(C.G + '\n  两边网络完全一致，无需 ECO。' + C.N)
        return 0

    print('\n  %-10s %-5s %-18s %-18s' % ('位号', '焊盘', '原理图网络', 'PCB 网络'))
    print(C.D + '  ' + '─' * 58 + C.N)
    for des, pin, s, p in sorted(rows):
        print('  %-10s %-5s %-18s %-18s' % (des, pin, s or '(空)', p or '(空)'))
    print(C.D + '\n  共 %d 处漂移。' % len(rows) + C.N)

    if not args.apply:
        print('\n  加 --apply 把 PCB 焊盘网络按原理图改写（自动备份源文件）。')
        return 0

    # 按文件分组改写 PAD_NET 行的 padNet 字段
    want = {(des, pin): s for des, pin, s, p in rows}
    fixed = 0
    for doc in prj.pcbs:
        path = doc.source
        docs_now, lines = parse_file(path)
        backup = '%s.bak.%s' % (path, datetime.now().strftime('%Y%m%d%H%M%S%f'))
        changed = False
        for d in docs_now:
            if d.doctype != 'PCB':
                continue
            for a in d.atoms:
                if a.type != 'PAD_NET' or not a.payload:
                    continue
                nid = a.id
                if not (isinstance(nid, list) and len(nid) >= 3):
                    continue
                des = pcb.comps.get(str(nid[1]), '?')
                key = (des, str(nid[2]))
                if key not in want:
                    continue
                old = str(a.payload.get('padNet') or '')
                new = want[key]
                if old == new:
                    continue
                needle = '"padNet":' + json.dumps(old, ensure_ascii=False)
                repl = '"padNet":' + json.dumps(new, ensure_ascii=False)
                if needle not in a.raw:
                    needle = '"padNet": ' + json.dumps(old, ensure_ascii=False)
                    repl = '"padNet": ' + json.dumps(new, ensure_ascii=False)
                if needle in a.raw:
                    lines[a.idx] = a.raw.replace(needle, repl)
                    fixed += 1
                    changed = True
        if changed:
            shutil.copy2(path, backup)
            with open(path, 'wb') as f:
                f.write('\n'.join(lines).encode(ENC, ERR))
            print(C.G + '  已写回 %s（备份 %s）' % (path, os.path.basename(backup)) + C.N)
    print(C.G + '\n  共改写 %d 个焊盘网络。请重新跑 audit 复核。' % fixed + C.N)
    return 0


# ----------------------------------------------------------------------------
# 10. 动作三：bom
# ----------------------------------------------------------------------------
def do_bom(args):
    prj = Project(args.project)
    rows = build_bom(prj)
    if not rows:
        print('没有提取到位号，检查工程是否已画原理图。')
        return 0

    # 归并
    groups = defaultdict(list)
    for r in rows:
        key = (r['lcsc'] or ('~' + r['device']), r['value'], r['footprint'])
        groups[key].append(r)

    print('\n%s%s  ·  BOM%s' % (C.W, prj.name, C.N))
    print('%s  %d 个位号 → %d 个料号%s'
          % (C.D, len(rows), len(groups), C.N))
    print('\n  %-14s %-26s %-12s %-22s %-10s %s'
          % ('位号', '器件', '值', '封装', 'LCSC', '数量'))
    print(C.D + '  ' + '─' * 96 + C.N)
    for key, lst in sorted(groups.items(), key=lambda kv: kv[1][0]['designator']):
        des = ','.join(sorted(x['designator'] for x in lst))
        if len(des) > 14:
            des = des[:12] + '..'
        e = lst[0]
        print('  %-14s %-26s %-12s %-22s %-10s %d'
              % (des, (e['device'] or '')[:26], (e['value'] or '')[:12],
                 (e['footprint'] or '')[:22], e['lcsc'] or C.R + '无' + C.N, len(lst)))

    # 降本
    sug = []
    no_lcsc = [r for r in rows if not r['lcsc']]
    for r in no_lcsc:
        sug.append(('必办', '缺料号', '%s（%s）没有立创料号，无法报价/下单'
                    % (r['designator'], r['device'] or r['value'])))

    # 同值不同封装
    by_val = defaultdict(set)
    for r in rows:
        if r['value'] and r['footprint']:
            by_val[r['value']].add(r['footprint'])
    for val, fps in by_val.items():
        if len(fps) > 1:
            sug.append(('建议', '封装不统一', '值 %s 出现 %d 种封装：%s'
                        % (val, len(fps), ', '.join(sorted(fps)))))

    # 同料号复用：只做一条汇总，不逐条刷屏
    by_lcsc = defaultdict(list)
    for r in rows:
        if r['lcsc']:
            by_lcsc[r['lcsc']].append(r['designator'])
    reused = {k: v for k, v in by_lcsc.items() if len(v) > 1}
    if reused:
        sug.append(('优化', '合并下单', '%d 个料号被多个位号复用（共 %d 个件），'
                    '下单按料号合并即可，详见上方 BOM' % (len(reused), sum(len(v) for v in reused.values()))))

    # 品种数
    kinds = len(groups)
    total = len(rows)
    if kinds > 20:
        sug.append(('建议', '品种偏多', '共 %d 种料 / %d 个件，手工焊接与备料成本偏高，'
                    '优先合并同值不同封装的电阻电容' % (kinds, total)))

    print('\n%s  降本与可制造性建议%s' % (C.W, C.N))
    print(C.D + '─' * 64 + C.N)
    if not sug:
        print('  没有可优化的点。')
    for tag, kind, msg in sug:
        print('  %s[%s]%s %-8s %s' % (C.Y if tag != '必办' else C.R, tag, C.N, kind, msg))

    if args.csv:
        import csv as _csv
        with open(args.csv, 'w', newline='', encoding='utf-8-sig') as f:
            w = _csv.writer(f)
            w.writerow(['位号', '器件', '值', '封装', 'LCSC', '数量', '说明'])
            for key, lst in sorted(groups.items(), key=lambda kv: kv[1][0]['designator']):
                e = lst[0]
                w.writerow([','.join(sorted(x['designator'] for x in lst)), e['device'],
                            e['value'], e['footprint'], e['lcsc'], len(lst), e['desc'][:80]])
        print(C.D + '\n  CSV → %s' % args.csv + C.N)
    return 0


# ----------------------------------------------------------------------------
# 11. dump（调试）
# ----------------------------------------------------------------------------
def do_dump(args):
    prj = Project(args.project)
    targets = {'SYMBOL': prj.symbols, 'DEVICE': prj.devices, 'FOOTPRINT': prj.footprints}
    if args.doc in targets:
        docs = list(targets[args.doc].values())
    elif args.doc == 'SCH_PAGE':
        docs = prj.pages
    elif args.doc == 'PCB':
        docs = prj.pcbs
    else:
        raise SystemExit('未知文档类型：%s' % args.doc)
    for d in docs[:1]:
        print('%s %s atoms=%d  %s' % (d.doctype, d.uuid, len(d.atoms), d.source))
        for a in d.atoms[:args.limit]:
            print('%5d %-16s %s' % (a.idx + 1, a.type,
                                    json.dumps(a.payload, ensure_ascii=False)[:220]))
    return 0


# ----------------------------------------------------------------------------
# 12. CLI
# ----------------------------------------------------------------------------
def main(argv=None):
    ap = argparse.ArgumentParser(prog='eprj_doctor', description='嘉立创EDA Pro .eprj3 审图 / ECO / BOM 工具')
    sub = ap.add_subparsers(dest='cmd')

    a = sub.add_parser('audit', help='审图排雷')
    a.add_argument('project')
    a.add_argument('--json', help='把结果写成 JSON')
    a.add_argument('--cli', action='store_true', help='额外调用编辑器 format validate')
    a.add_argument('--no-routing-check', action='store_true')
    a.set_defaults(func=do_audit)

    e = sub.add_parser('eco', help='网络漂移比对 / 器件与网络改写')
    e.add_argument('project')
    e.add_argument('--apply', action='store_true', help='真正写盘（默认只预览，写盘前自动备份）')
    e.add_argument('--des', help='位号，如 R3 / U3（多部件会一起改）')
    e.add_argument('--value', help='改 Value 属性（阻值/容值/型号）')
    e.add_argument('--fp', help='改封装（给封装名，须在工程封装库里）')
    e.add_argument('--lcsc', help='改立创料号（如 C25804）')
    e.add_argument('--net-from', help='旧网络名')
    e.add_argument('--net-to', help='新网络名（原理图 + PCB 一起改）')
    e.set_defaults(func=do_eco)

    b = sub.add_parser('bom', help='物料表与降本')
    b.add_argument('project')
    b.add_argument('--csv', help='导出 CSV')
    b.set_defaults(func=do_bom)

    d = sub.add_parser('dump', help='调试：打印文档记录')
    d.add_argument('project')
    d.add_argument('--doc', default='SCH_PAGE')
    d.add_argument('--limit', type=int, default=40)
    d.set_defaults(func=do_dump)

    args = ap.parse_args(argv)
    if not getattr(args, 'cmd', None):
        ap.print_help()
        return 2
    return args.func(args)


if __name__ == '__main__':
    sys.exit(main())
