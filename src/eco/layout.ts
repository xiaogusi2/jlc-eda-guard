/**
 * ECO 排版避让：在原理图图页上为新器件寻找无碰撞的空白安全区。
 *
 * 坐标系：原理图源数据坐标，单位 0.01 inch（10 mil），X 向右 Y 向上。
 * 输入是图页上全部图元（器件/导线/文本/属性）的包围盒，以及待连接引脚坐标。
 * 输出新电阻中心坐标、两引脚坐标、到源引脚的曼哈顿走线，以及评分。
 *
 * 实现方式：函数体以纯 JS 源码字符串保存，既能在 Node 端 `new Function` 加载做测试，
 * 也能原样嵌入编辑器内执行的脚本（不能用 `.toString()`——tsx/esbuild 的 keepNames
 * 会给函数名注入 `__name(...)` 包装，在编辑器沙箱里会报 `__name is not defined`）。
 *
 * 算法：
 *  1. 在整页包围盒内按网格枚举电阻中心候选点；
 *  2. 电阻本体 + 值标签 + 网络符号（pin2 上方 20）整体占位不得与任何图元包围盒相交；
 *  3. 候选走线支持 VH / HV 两种两段式，以及经由“空白行/空白列”的三段式绕行；
 *  4. 评分 = 曼哈顿距离 + 走线穿越障碍重罚 + 折弯数 + 相对源引脚的方位，
 *     优先选择近、直、不穿越文字/器件的空白安全区。
 */

export interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface PlacementOptions {
  /** 包围盒安全边距（默认 10） */
  margin?: number;
  /** 搜索网格步长（默认 20） */
  step?: number;
  /** 走线穿越每个障碍的扣分（默认 1000） */
  collisionPenalty?: number;
  /** 折弯扣分（默认 15） */
  bendPenalty?: number;
  /** 源引脚所属连接器的包围盒：走线从该器件引出，允许穿越它本身 */
  ownerBox?: Box;
}

export interface PlacementResult {
  /** 新电阻放置中心 */
  x: number;
  y: number;
  /** 电阻引脚 1（左）与引脚 2（右） */
  pin1: Point;
  pin2: Point;
  /** 源引脚 → 电阻 pin1 的折线 */
  route: Point[];
  /** 网络符号位置（pin2 上方 20 单位） */
  flag: Point;
  /** 选择评分，越小越好 */
  score: number;
  /** 走线穿越的障碍数量 */
  routeCollisions: number;
  /** 走线折弯数 */
  bends: number;
  /** 走线曼哈顿长度 */
  routeLength: number;
  /** 选择的走线形态（VH/HV/row/col） */
  routeKind: string;
}

/** 纯 JS 源码：可直接嵌入编辑器脚本，也可 `new Function` 加载。 */
export const FIND_SAFE_PLACEMENT_SOURCE = `function findSafePlacement(pin, obstacles, bounds, options) {
  function overlaps(a, b, margin) {
    return a.minX - margin < b.maxX && a.maxX + margin > b.minX && a.minY - margin < b.maxY && a.maxY + margin > b.minY;
  }
  function pointInside(p, b, pad) {
    return p.x > b.minX - pad && p.x < b.maxX + pad && p.y > b.minY - pad && p.y < b.maxY + pad;
  }
  var owner = (options && options.ownerBox) ? options.ownerBox : null;
  function isOwner(o) {
    return !!owner && Math.abs(o.minX - owner.minX) < 0.01 && Math.abs(o.minY - owner.minY) < 0.01 && Math.abs(o.maxX - owner.maxX) < 0.01 && Math.abs(o.maxY - owner.maxY) < 0.01;
  }
  function segmentHits(a, b, ignoreNear, ignoreRadius, thickness) {
    var seg = {
      minX: Math.min(a.x, b.x) - thickness,
      maxX: Math.max(a.x, b.x) + thickness,
      minY: Math.min(a.y, b.y) - thickness,
      maxY: Math.max(a.y, b.y) + thickness,
    };
    var count = 0;
    for (var i = 0; i < obstacles.length; i++) {
      var o = obstacles[i];
      if (!o) continue;
      if (isOwner(o)) continue;
      if (overlaps(seg, o, 0)) count++;
    }
    return count;
  }
  function freeCenters(axis, lo, hi, pad, minGap) {
    var intervals = [];
    for (var i = 0; i < obstacles.length; i++) {
      var o = obstacles[i];
      if (!o) continue;
      if (axis === "y") intervals.push([o.minY - pad, o.maxY + pad]);
      else intervals.push([o.minX - pad, o.maxX + pad]);
    }
    intervals.sort(function (a, b) { return a[0] - b[0]; });
    var merged = [];
    for (var j = 0; j < intervals.length; j++) {
      var cur = intervals[j];
      var last = merged[merged.length - 1];
      if (last && cur[0] <= last[1]) {
        if (cur[1] > last[1]) last[1] = cur[1];
      } else {
        merged.push([cur[0], cur[1]]);
      }
    }
    var out = [];
    var cursor = lo;
    for (var k = 0; k < merged.length; k++) {
      if (merged[k][0] - cursor >= minGap) out.push((cursor + merged[k][0]) / 2);
      if (merged[k][1] > cursor) cursor = merged[k][1];
    }
    if (hi - cursor >= minGap) out.push((cursor + hi) / 2);
    return out;
  }
  function evaluate(points, ignoreNear, ignoreRadius) {
    var hits = 0;
    var length = 0;
    var bends = points.length - 2;
    for (var i = 1; i < points.length; i++) {
      var a = points[i - 1];
      var b = points[i];
      if (!a || !b) continue;
      length += Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
      hits += segmentHits(a, b, ignoreNear, ignoreRadius, 3);
    }
    if (bends < 0) bends = 0;
    return { hits: hits, length: length, bends: bends };
  }

  var margin = (options && options.margin != null) ? options.margin : 10;
  var step = (options && options.step) || 20;
  var collisionPenalty = (options && options.collisionPenalty != null) ? options.collisionPenalty : 1000;
  var bendPenalty = (options && options.bendPenalty != null) ? options.bendPenalty : 15;
  var halfW = 34;
  var halfH = 18;
  var flagHalfW = 16;
  var flagDy = 20;
  var flagTop = 26;
  var minX = Math.max(bounds.minX + halfW, 20);
  var maxX = Math.max(bounds.maxX - (20 + flagHalfW), minX);
  var minY = Math.max(bounds.minY + halfH, 20);
  var maxY = Math.max(bounds.maxY - (flagDy + flagTop), minY);
  var gridStep = Math.max(step, 4);
  // 原理图网格为 10 单位（100 mil）：器件、走线折点都对齐网格，避免官方 NETOBJECTONGRID 警告
  var snap = function (v) { return Math.round(v / 10) * 10; };
  var startY = Math.ceil((minY - 1e-9) / gridStep) * gridStep;
  var startX = Math.ceil((minX - 1e-9) / gridStep) * gridStep;

  // 预计算：整页空白行 / 空白列的中心，作为三段式绕行走廊（对齐 10 单位网格）
  var rowCenters = freeCenters("y", bounds.minY, bounds.maxY, 8, 16).slice(0, 5).map(snap);
  var colCenters = freeCenters("x", bounds.minX, bounds.maxX, 8, 16).slice(0, 5).map(snap);
  // 页边走廊：器件/文字都被包在页内时，沿页面最外圈绕行往往是一条零穿越的通道
  rowCenters.push(snap(bounds.minY + 6), snap(bounds.maxY - 6));
  colCenters.push(snap(bounds.minX + 6), snap(bounds.maxX - 6));

  var best = null;
  for (var cy = startY; cy <= maxY + 1e-6; cy += gridStep) {
    for (var cx = startX; cx <= maxX + 1e-6; cx += gridStep) {
      var p1 = { x: cx - 20, y: cy };
      var p2 = { x: cx + 20, y: cy };
      var flag = { x: p2.x, y: p2.y + flagDy };
      var placeBox = {
        minX: cx - halfW,
        minY: cy - halfH,
        maxX: Math.max(cx + halfW, flag.x + flagHalfW),
        maxY: Math.max(cy + halfH, flag.y + flagTop),
      };
      var blocked = false;
      for (var i = 0; i < obstacles.length; i++) {
        var o = obstacles[i];
        if (o && overlaps(placeBox, o, margin)) { blocked = true; break; }
      }
      if (blocked) continue;

      var dx = Math.abs(cx - pin.x);
      var dy = Math.abs(cy - pin.y);
      var baseScore = dx + dy * 1.4 + (cx < pin.x ? 60 : 0);
      if (best && baseScore >= best.score) continue;

      var candidates = [];
      var vh = [{ x: pin.x, y: pin.y }];
      if (pin.y !== cy) vh.push({ x: pin.x, y: cy });
      vh.push(p1);
      candidates.push({ kind: "VH", points: vh });
      var hv = [{ x: pin.x, y: pin.y }];
      if (pin.x !== p1.x) hv.push({ x: p1.x, y: pin.y });
      hv.push(p1);
      candidates.push({ kind: "HV", points: hv });
      for (var r = 0; r < rowCenters.length; r++) {
        var y0 = rowCenters[r];
        if (y0 === pin.y || y0 === cy) continue;
        var rowRoute = [{ x: pin.x, y: pin.y }, { x: pin.x, y: y0 }, { x: p1.x, y: y0 }, p1];
        candidates.push({ kind: "row", points: rowRoute });
      }
      for (var c = 0; c < colCenters.length; c++) {
        var x0 = colCenters[c];
        if (x0 === pin.x || x0 === p1.x) continue;
        var colRoute = [{ x: pin.x, y: pin.y }, { x: x0, y: pin.y }, { x: x0, y: cy }, p1];
        candidates.push({ kind: "col", points: colRoute });
      }

      for (var k = 0; k < candidates.length; k++) {
        var cand = candidates[k];
        var ev = evaluate(cand.points, pin, 8);
        var score = baseScore + ev.hits * collisionPenalty + ev.bends * bendPenalty + ev.length * 0.15;
        if (!best || score < best.score) {
          // 简化折线：去掉相邻重复点
          var simplified = [];
          for (var q = 0; q < cand.points.length; q++) {
            var pt = cand.points[q];
            var prev = simplified[simplified.length - 1];
            if (!prev || prev.x !== pt.x || prev.y !== pt.y) simplified.push(pt);
          }
          best = {
            x: cx, y: cy,
            pin1: p1, pin2: p2,
            route: simplified,
            flag: flag,
            score: score,
            routeCollisions: ev.hits,
            bends: ev.bends,
            routeLength: ev.length,
            routeKind: cand.kind,
          };
        }
      }
    }
  }

  if (!best) {
    var fx = pin.x + (pin.x - 40 < 10 ? 40 : -40);
    var fy = pin.y - 30;
    var fallbackRoute = [{ x: pin.x, y: pin.y }];
    if (pin.y !== fy) fallbackRoute.push({ x: pin.x, y: fy });
    fallbackRoute.push({ x: fx - 20, y: fy });
    return {
      x: fx, y: fy,
      pin1: { x: fx - 20, y: fy },
      pin2: { x: fx + 20, y: fy },
      route: fallbackRoute,
      flag: { x: fx + 20, y: fy + 20 },
      score: Infinity,
      routeCollisions: -1,
      bends: fallbackRoute.length - 2,
      routeLength: 0,
      routeKind: "fallback",
    };
  }
  return best;
}`;

type FindSafePlacement = (pin: Point, obstacles: Box[], bounds: Box, options?: PlacementOptions) => PlacementResult;

/** Node 端可用版本（内嵌脚本里直接使用 FIND_SAFE_PLACEMENT_SOURCE）。 */
export const findSafePlacement: FindSafePlacement = new Function(
  `return (${FIND_SAFE_PLACEMENT_SOURCE});`,
)() as FindSafePlacement;
