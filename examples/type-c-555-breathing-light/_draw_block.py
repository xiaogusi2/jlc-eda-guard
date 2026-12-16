# -*- coding: utf-8 -*-
from PIL import Image, ImageDraw, ImageFont

W, H = 1250, 780
img = Image.new("RGB", (W, H), "#FFFFFF")
d = ImageDraw.Draw(img)

F = "C:/Windows/Fonts/msyh.ttc"
FB = "C:/Windows/Fonts/msyhbd.ttc"
f_title = ImageFont.truetype(FB, 30)
f_box   = ImageFont.truetype(FB, 19)
f_sub   = ImageFont.truetype(F, 14)
f_lbl   = ImageFont.truetype(F, 14)
f_band  = ImageFont.truetype(FB, 15)
f_note  = ImageFont.truetype(F, 14)

C_RED   = ("#C0392B", "#FDECEA")
C_ORG   = ("#CA6F1E", "#FDF2E3")
C_BLUE  = ("#2471A3", "#EAF2F8")
C_GREEN = ("#1E8449", "#E9F7EF")
C_GRAY  = ("#566573", "#F4F6F7")
LINE    = "#34495E"


def box(x, y, w, h, title, sub="", color=C_GRAY, r=8, ts=19, ss=14):
    stroke, fill = color
    d.rounded_rectangle([x, y, x + w, y + h], radius=r, fill=fill, outline=stroke, width=2)
    tw = d.textlength(title, font=ImageFont.truetype(FB, ts))
    d.text((x + (w - tw) / 2, y + (10 if sub else (h - ts) / 2 - 3)), title,
           font=ImageFont.truetype(FB, ts), fill=stroke)
    if sub:
        sw = d.textlength(sub, font=ImageFont.truetype(F, ss))
        d.text((x + (w - sw) / 2, y + h - ss - 8), sub,
               font=ImageFont.truetype(F, ss), fill="#414141")


def arrow(pts, color=LINE, wdt=2, head=7):
    for i in range(len(pts) - 1):
        d.line([pts[i], pts[i + 1]], fill=color, width=wdt)
    (x1, y1), (x2, y2) = pts[-2], pts[-1]
    if x1 == x2:
        s = 1 if y2 > y1 else -1
        d.polygon([(x2, y2), (x2 - head, y2 - s * head * 1.6), (x2 + head, y2 - s * head * 1.6)], fill=color)
    else:
        s = 1 if x2 > x1 else -1
        d.polygon([(x2, y2), (x2 - s * head * 1.6, y2 - head), (x2 - s * head * 1.6, y2 + head)], fill=color)


def label(x, y, t, color="#1B2631"):
    d.text((x, y), t, font=f_lbl, fill=color)


# ---------------- title ----------------
d.text((40, 24), "Type-C 充电 + 单节锂电 + 555 呼吸灯 · 系统框图", font=f_title, fill="#17202A")
d.text((40, 62), "v1.0  |  30 × 30 mm  |  全部贴片  |  TLC556 + MCP6001 双三角 PWM", font=f_note, fill="#5D6D7E")

# ---------------- band 1 ----------------
box(40, 80, 150, 95, "J1 Type-C 16P", "CC1/CC2 各 5.1k↓GND", C_RED)
box(215, 90, 80, 75, "F1", "PTC 0.5A", C_RED, ts=17, ss=13)
box(330, 80, 180, 95, "U1 TP4056", "线性充电 255mA", C_RED)
box(540, 80, 180, 95, "U2/U3 保护", "DW01A + FS8205A", C_RED, ss=13)
box(750, 80, 120, 95, "BT1 3.7V", "500mAh LiPo", C_GRAY, ts=17, ss=13)

arrow([(190, 127), (215, 127)])
arrow([(295, 127), (330, 127)])
arrow([(510, 127), (540, 127)])
arrow([(720, 127), (750, 127)])
label(512, 103, "BAT+")

# VIN branch down to OR
arrow([(255, 165), (255, 195), (385, 195), (385, 252)])
label(262, 172, "VIN", "#C0392B")
# BAT+ branch down to OR
arrow([(630, 175), (630, 222), (470, 222), (470, 252)])
label(560, 200, "BAT+", "#C0392B")

# ---------------- band 2 ----------------
box(330, 250, 180, 90, "D1 / D2 或门", "VSYS = max(5V, BAT+)", C_ORG, ts=17, ss=13)
box(540, 255, 100, 80, "SW1", "ON / OFF", C_ORG, ts=18, ss=13)
box(680, 240, 170, 110, "U4 MT3608", "升压 3.0→5.0V", C_ORG, ts=18, ss=13)

arrow([(510, 295), (540, 295)])
arrow([(640, 295), (680, 295)])
label(642, 272, "VBOOST")

# 5V rail
RAIL_Y = 385
d.line([(765, 350), (765, RAIL_Y)], fill="#CA6F1E", width=3)
d.line([(350, RAIL_Y), (1000, RAIL_Y)], fill="#CA6F1E", width=3)
label(905, RAIL_Y - 30, "+5.0V  /  35mA 峰值", "#CA6F1E")

# ---------------- band 3 ----------------
d.text((40, 430), "控制", font=f_band, fill="#85929E")
# U5 container
d.rounded_rectangle([330, 410, 590, 555], radius=8, fill="#EAF2F8", outline="#2471A3", width=2)
d.text((342, 416), "U5 TLC556", font=ImageFont.truetype(FB, 17), fill="#2471A3")
box(345, 440, 230, 48, "A：0.32 Hz 慢三角", "1.67–3.33 V（参考）", C_BLUE, ts=15, ss=12)
box(345, 496, 230, 48, "B：1 kHz 快三角", "1.67–3.33 V（载波）", C_BLUE, ts=15, ss=12)

box(640, 435, 160, 80, "U6 MCP6001", "比较器 → PWM", C_BLUE, ts=17, ss=13)
box(640, 565, 160, 70, "Q1 AO3400", "低边开关", C_BLUE, ts=17, ss=13)
box(860, 545, 130, 100, "LED1/2", "暖白 2×17.5mA", C_GREEN, ts=17, ss=13)

arrow([(590, 464), (640, 464)])
arrow([(590, 520), (640, 500)])
arrow([(720, 515), (720, 565)])
arrow([(800, 600), (860, 600)])

# rail drops
arrow([(460, RAIL_Y), (460, 410)], head=6)
arrow([(700, RAIL_Y), (700, 435)], head=6)
arrow([(925, RAIL_Y), (925, 545)], head=6)

# ---------------- principle note ----------------
d.rounded_rectangle([48, 582, 592, 676], radius=8, fill="#FBFCFC", outline="#D5DBDB", width=1)
d.text((62, 592), "呼吸是怎么来的", font=ImageFont.truetype(FB, 15), fill="#1B2631")
d.text((62, 614), "① B 路 1kHz 快三角（载波）与 A 路 0.32Hz 慢三角（参考）送 U6 比较", font=f_note, fill="#414141")
d.text((62, 636), "② 每个载波周期输出一方波，占空比随慢三角从 0% 线性升到 100%", font=f_note, fill="#414141")
d.text((62, 658), "③ Q1 斩波 → 人眼看到约 3.09s 一次「全暗 → 全亮」的平滑呼吸", font=f_note, fill="#414141")

# ---------------- GND note ----------------
d.line([(40, 700), (1210, 700)], fill="#85929E", width=1)
d.text((40, 712), "GND：所有模块共地；电池负极 B− 经 FS8205A 双 MOS 后才到系统 GND（P−），画原理图时勿合并这两个网络",
       font=f_note, fill="#566573")
d.text((40, 736), "关键值：充电 5V/255mA · 升压 5.0V · 呼吸 3.09s · 载波 1.05kHz · LED 2×17.5mA · 待机 <1mA",
       font=f_note, fill="#566573")

# legend
lx = 1000
for i, (t, c) in enumerate([("充电", C_RED), ("电源", C_ORG), ("控制", C_BLUE), ("负载", C_GREEN)]):
    y = 90 + i * 26
    d.rounded_rectangle([lx, y, lx + 18, y + 14], radius=3, fill=c[1], outline=c[0], width=2)
    d.text((lx + 26, y - 1), t, font=f_note, fill="#414141")

from pathlib import Path
img.save(str(Path(__file__).with_name("04_系统框图.png")), "PNG")
print("saved", img.size)
