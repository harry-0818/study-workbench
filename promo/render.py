#!/usr/bin/env python3
"""学习工作台 · 宣传动画渲染器

用法：
    python3 render.py still 5.0      # 渲染单帧到 out/still-5.0.png
    python3 render.py video          # 渲染整片 + 封面 + GIF
"""
import math
import os
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

W, H = 1920, 1080
FPS = 30
DURATION = 26.5
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "out")

PAPER = (246, 243, 236)
CARD = (255, 253, 249)
INK = (43, 39, 35)
INK_SOFT = (85, 78, 70)
MUTED = (141, 133, 122)
LINE = (231, 224, 211)
GREEN = (47, 107, 79)
GREEN_D = (38, 84, 63)
GREEN_L = (230, 240, 233)
AMBER = (191, 122, 36)
AMBER_L = (251, 239, 221)
BLUE = (60, 90, 166)
BLUE_L = (232, 238, 251)
RED = (164, 74, 74)
RED_L = (253, 234, 234)
DARK = (26, 24, 20)

FDIR = "/System/Library/Fonts"
FONTS = {}


def font(kind, size):
    key = (kind, size)
    if key in FONTS:
        return FONTS[key]
    if kind == "head":
        f = ImageFont.truetype(f"{FDIR}/STHeiti Medium.ttc", size, index=0)
    elif kind == "body":
        f = ImageFont.truetype(f"{FDIR}/Hiragino Sans GB.ttc", size, index=0)
    elif kind == "num":
        f = ImageFont.truetype(f"{FDIR}/SFNS.ttf", size, index=0)
    elif kind == "mono":
        f = ImageFont.truetype(f"{FDIR}/Menlo.ttc", size, index=0)
    else:
        raise ValueError(kind)
    FONTS[key] = f
    return f


# ---------------------------------------------------------------- 基础工具
def clamp01(x):
    return max(0.0, min(1.0, x))


def ease_out(t):
    t = clamp01(t)
    return 1 - (1 - t) ** 3


def ease_in_out(t):
    t = clamp01(t)
    return t * t * (3 - 2 * t)


def ease_out_back(t, s=1.70158):
    t = clamp01(t) - 1
    return 1 + (s + 1) * t ** 3 + s * t ** 2


def seq(t, start, dur):
    if dur <= 0:
        return 1.0 if t >= start else 0.0
    return clamp01((t - start) / dur)


def lerp(a, b, t):
    return a + (b - a) * t


def mix(c1, c2, t):
    return tuple(int(round(lerp(a, b, t))) for a, b in zip(c1, c2))


def with_alpha(img, alpha):
    if alpha >= 255:
        return img
    out = img.copy()
    a = out.getchannel("A").point(lambda v: int(v * alpha / 255))
    out.putalpha(a)
    return out


def layer():
    return Image.new("RGBA", (W, H), (0, 0, 0, 0))


def tracked_width(d, s, f, tracking=0):
    if not s:
        return 0
    return sum(d.textlength(ch, font=f) for ch in s) + tracking * (len(s) - 1)


def draw_tracked(d, xy, s, f, fill, tracking=0, anchor="mm"):
    total = tracked_width(d, s, f, tracking)
    x = xy[0] - total / 2 if anchor[0] == "m" else xy[0]
    y = xy[1]
    for ch in s:
        d.text((x, y), ch, font=f, fill=fill, anchor="lm")
        x += d.textlength(ch, font=f) + tracking


def text(d, xy, s, f, fill, anchor="lt"):
    d.text(xy, s, font=f, fill=fill, anchor=anchor)


def text_w(d, s, f):
    return d.textlength(s, font=f)


def rich_width(d, parts, kind, size):
    f = font(kind, size)
    sf = font(kind, int(size * 0.62))
    total = 0
    for txt, sup in parts:
        total += d.textlength(txt, font=(sf if sup else f))
    return total


def draw_rich(d, x, y, parts, kind, size, fill):
    """parts: [(text, is_superscript)]，用来画 x³ 这类上标。"""
    f = font(kind, size)
    sf = font(kind, int(size * 0.62))
    for txt, sup in parts:
        if sup:
            d.text((x, y - size * 0.33), txt, font=sf, fill=fill, anchor="lm")
            x += d.textlength(txt, font=sf)
        else:
            d.text((x, y), txt, font=f, fill=fill, anchor="lm")
            x += d.textlength(txt, font=f)
    return x


def wrap_cjk(s, f, max_w, d):
    lines, cur = [], ""
    for ch in s:
        if ch == "\n":
            lines.append(cur)
            cur = ""
            continue
        trial = cur + ch
        if d.textlength(trial, font=f) <= max_w or not cur:
            cur = trial
        else:
            lines.append(cur)
            cur = ch
    if cur:
        lines.append(cur)
    return lines


# ---------------------------------------------------------------- 背景与卡片
def build_background():
    base = Image.new("RGB", (W, H), PAPER)
    top = Image.new("RGB", (W, H), (255, 252, 244))
    mask = Image.linear_gradient("L").resize((W, H)).point(lambda v: int(v * 0.55))
    base = Image.composite(top, base, mask)

    glow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse((-300, -420, 1100, 620), fill=(226, 240, 230, 120))
    gd.ellipse((1150, 520, 2200, 1300), fill=(250, 236, 210, 130))
    glow = glow.filter(ImageFilter.GaussianBlur(150))
    base = Image.alpha_composite(base.convert("RGBA"), glow)

    vig = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    vd = ImageDraw.Draw(vig)
    vd.ellipse((-260, -200, W + 260, H + 200), fill=(255, 255, 255, 26))
    vig = vig.filter(ImageFilter.GaussianBlur(180))
    base = Image.alpha_composite(base, vig)
    return base.convert("RGB")


BG = None
CACHE = {}


def background():
    global BG
    if BG is None:
        BG = build_background()
    return BG


def card(w, h, r=26, fill=CARD, border=LINE, shadow=True):
    key = ("card", w, h, r, fill, border, shadow)
    if key in CACHE:
        return CACHE[key]
    pad = 70 if shadow else 0
    img = Image.new("RGBA", (w + pad * 2, h + pad * 2), (0, 0, 0, 0))
    if shadow:
        sh = Image.new("RGBA", img.size, (0, 0, 0, 0))
        sd = ImageDraw.Draw(sh)
        sd.rounded_rectangle((pad, pad + 16, pad + w, pad + h + 16), r, fill=(64, 50, 30, 46))
        sh = sh.filter(ImageFilter.GaussianBlur(26))
        img = Image.alpha_composite(img, sh)
    d = ImageDraw.Draw(img)
    d.rounded_rectangle((pad, pad, pad + w, pad + h), r, fill=fill, outline=border, width=2)
    CACHE[key] = (img, pad)
    return CACHE[key]


def paste_card(base, sprite, x, y, alpha=255):
    img, pad = sprite
    if alpha < 255:
        img = with_alpha(img, alpha)
    base.alpha_composite(img, (int(round(x - pad)), int(round(y - pad))))


def pill(d, box, fill, outline=None, r=None):
    r = r if r is not None else (box[3] - box[1]) // 2
    d.rounded_rectangle(box, r, fill=fill, outline=outline, width=2 if outline else 1)


def tag(d, x, y, label, fg, bg, size=22):
    f = font("body", size)
    w = text_w(d, label, f) + 26
    h = size + 18
    d.rounded_rectangle((x, y, x + w, y + h), 9, fill=bg)
    text(d, (x + 13, y + h / 2), label, f, fg, anchor="lm")
    return w, h


# ---------------------------------------------------------------- 场景：开场
def scene_intro(t):
    L = layer()
    d = ImageDraw.Draw(L)

    logo_p = ease_out_back(seq(t, 0.15, 0.75))
    if logo_p > 0.001:
        s = int(132 * (0.55 + 0.45 * logo_p))
        x = 960 - s / 2
        y = 340 - s / 2 + (1 - logo_p) * 40
        tile = Image.new("RGBA", (s, s), (0, 0, 0, 0))
        td = ImageDraw.Draw(tile)
        td.rounded_rectangle((0, 0, s - 1, s - 1), int(s * 0.26), fill=GREEN)
        td.rounded_rectangle((0, 0, s - 1, s - 1), int(s * 0.26), outline=GREEN_D, width=max(2, s // 40))
        f = font("head", int(s * 0.58))
        td.text((s / 2, s / 2 + s * 0.03), "∑", font=f, fill=(244, 248, 242), anchor="mm")
        shadow = Image.new("RGBA", (s + 80, s + 100), (0, 0, 0, 0))
        sd = ImageDraw.Draw(shadow)
        sd.rounded_rectangle((40, 50, 40 + s, 50 + s), int(s * 0.26), fill=(38, 84, 63, 90))
        shadow = shadow.filter(ImageFilter.GaussianBlur(24))
        L.alpha_composite(shadow, (int(x - 40), int(y - 40)))
        L.alpha_composite(tile, (int(x), int(y)))

    p1 = ease_out(seq(t, 0.55, 0.8))
    if p1 > 0:
        f = font("head", 84)
        c = (*INK, int(255 * p1))
        d.text((960, 585 + (1 - p1) * 26), "学习工作台", font=f, fill=c, anchor="mm")

    p2 = ease_out(seq(t, 0.95, 0.8))
    if p2 > 0:
        f = font("body", 34)
        c = (*MUTED, int(255 * p2))
        draw_tracked(d, (960, 672 + (1 - p2) * 18), "高中全科  ·  每天 18:00", f, c, 2)

    p3 = ease_in_out(seq(t, 1.25, 1.0))
    if p3 > 0:
        half = 320 * p3
        d.line((960 - half, 742, 960 + half, 742), fill=(*LINE, int(255 * p3)), width=3)

    p4 = ease_out(seq(t, 1.7, 0.7))
    if p4 > 0:
        f = font("body", 26)
        c = (*MUTED, int(200 * p4))
        d.text((960, 800 + (1 - p4) * 14), "不会的题，拍下来就能问", font=f, fill=c, anchor="mm")
    return L


# ---------------------------------------------------------------- 场景：仪表盘
TASKS = [
    ("读 1 篇时评，摘 3 个论点", "语文", (138, 90, 43), (247, 236, 221)),
    ("完成 1 组限时练习", "数学", BLUE, BLUE_L),
    ("复盘 3 道错题，写清错因", "物理", GREEN, GREEN_L),
    ("背 40 个单词（早晚各一遍）", "英语", RED, RED_L),
]
CHECK_AT = [2.3, 3.35, 4.4, 5.45]


def draw_ring(d, cx, cy, r, pct, width=20, track=(255, 255, 255, 0)):
    d.ellipse((cx - r, cy - r, cx + r, cy + r), outline=(236, 230, 219, 255), width=width)
    if pct <= 0.002:
        return
    start = -90
    end = -90 + 360 * pct
    d.arc((cx - r, cy - r, cx + r, cy + r), start, end, fill=GREEN, width=width)
    a = math.radians(end)
    ex, ey = cx + r * math.cos(a), cy + r * math.sin(a)
    cap = width * 0.38
    d.ellipse((ex - cap, ey - cap, ex + cap, ey + cap), fill=GREEN)


def scene_dashboard(t):
    L = layer()
    d = ImageDraw.Draw(L)

    # 文案
    p0 = ease_out(seq(t, 0.1, 0.7))
    if p0 > 0:
        draw_tracked(d, (150, 168 + (1 - p0) * 18), "每晚 18:00", font("body", 26), (*GREEN, int(255 * p0)), 3, anchor="lm")
        d.text((150, 205 + (1 - p0) * 22), "任务、打卡、专注", font=font("head", 72), fill=(*INK, int(255 * p0)), anchor="lt")
        d.text((150, 296 + (1 - p0) * 22), "一屏管完，不用来回切应用", font=font("body", 30), fill=(*MUTED, int(255 * p0)), anchor="lt")

    # 卡片
    p1 = ease_out(seq(t, 0.3, 0.9))
    if p1 <= 0:
        return L
    cy = 400 + (1 - p1) * 70
    paste_card(L, card(1080, 540), 120, cy, int(255 * p1))

    ox, oy = 120, cy

    # 进度环
    done = sum(1 for i, c in enumerate(CHECK_AT) if t >= c)
    ring_p = seq(t, 1.9, 3.6)
    pct = done / len(TASKS)
    smooth = ring_p * pct
    draw_ring(d, ox + 210, oy + 300, 118, smooth, width=22)
    fnum = font("num", 66)
    d.text((ox + 210, oy + 282), f"{int(round(smooth * 100))}%", font=fnum, fill=INK, anchor="mm")
    d.text((ox + 210, oy + 336), "今日完成", font=font("body", 24), fill=MUTED, anchor="mm")

    # 打卡进度
    d.text((ox + 210, oy + 452), f"{done} / 4 已完成", font=font("body", 26), fill=INK_SOFT, anchor="mm")
    if t > 1.6:
        pp = ease_out(seq(t, 1.6, 0.5))
        streak = int(7 * pp)
        label = f"连续打卡 {streak} 天"
        f = font("body", 24)
        w = text_w(d, label, f) + 44
        box = (ox + 210 - w / 2, oy + 482, ox + 210 + w / 2, oy + 520)
        pill(d, box, AMBER_L)
        d.text((ox + 210, oy + 501), label, font=f, fill=AMBER, anchor="mm")

    # 任务列表
    d.text((ox + 470, oy + 74), "今日任务", font=font("head", 30), fill=INK, anchor="lm")
    for i, (label, tagtxt, fg, bg) in enumerate(TASKS):
        ap = ease_out(seq(t, 0.9 + i * 0.13, 0.55))
        if ap <= 0:
            continue
        ry = oy + 140 + i * 96 + (1 - ap) * 18
        alpha = int(255 * ap)
        checked = t >= CHECK_AT[i]
        cp = ease_out(seq(t, CHECK_AT[i], 0.35)) if checked else 0

        d.rounded_rectangle((ox + 470, ry, ox + 1030, ry + 70), 14, fill=(255, 255, 255, alpha))
        box = (ox + 496, ry + 21, ox + 524, ry + 49)
        d.rounded_rectangle(box, 8, fill=(*GREEN, int(255 * cp)), outline=(*LINE, alpha), width=2)
        if cp > 0.2:
            s = 1.0
            cx, cy2 = (box[0] + box[2]) / 2, (box[1] + box[3]) / 2
            pts = [(cx - 7 * s, cy2 + 0), (cx - 2 * s, cy2 + 5 * s), (cx + 8 * s, cy2 - 6 * s)]
            d.line([pts[0], pts[1]], fill=(255, 255, 255, int(255 * cp)), width=3)
            d.line([pts[1], pts[2]], fill=(255, 255, 255, int(255 * cp)), width=3)

        f = font("body", 28)
        color = (*MUTED, alpha) if checked else (*INK_SOFT, alpha)
        d.text((ox + 546, ry + 35), label, font=f, fill=color, anchor="lm")
        if checked:
            w = text_w(d, label, f)
            d.line((ox + 546, ry + 35, ox + 546 + w * 0.94 * cp, ry + 35), fill=(*MUTED, int(150 * cp)), width=2)
        tw = text_w(d, tagtxt, font("body", 20)) + 22
        d.rounded_rectangle((ox + 1030 - tw - 16, ry + 22, ox + 1030 - 16, ry + 48), 8, fill=(*bg, alpha))
        d.text((ox + 1030 - tw / 2 - 16, ry + 35), tagtxt, font=font("body", 20), fill=(*fg, alpha), anchor="mm")
    return L


# ---------------------------------------------------------------- 场景：拍照
PHOTO_LINES = [
    [("质量 m=2kg 的物块沿倾角", 0)],
    [("30° 的斜面下滑，动摩擦因数", 0)],
    [("0.2，求物块下滑的加速度。", 0)],
]
CHAT_LINES = [
    ([("考点：牛顿第二定律与受力分解", 0)], 0.0),
    ([("沿斜面：mg sin30 - μmg cos30 = ma", 0)], 0.9),
    ([("a = 10×(0.5 - 0.2×0.87) ≈ 3.3 m/s", 0), ("2", 1)], 1.7),
    ([("易错：摩擦力方向与相对运动相反", 0)], 2.5),
]


def photo_paper(w, h):
    key = ("paper", w, h)
    if key in CACHE:
        return CACHE[key]
    img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle((0, 0, w - 1, h - 1), 18, fill=(253, 251, 245), outline=(232, 225, 212), width=2)
    for i in range(14):
        y = int(h * 0.16) + i * int(h * 0.056)
        d.line((int(w * 0.08), y, int(w * 0.92), y), fill=(238, 232, 220), width=2)
    size = max(12, int(w * 0.055))
    y = int(h * 0.16)
    for parts in PHOTO_LINES:
        draw_rich(d, int(w * 0.1), y, parts, "body", size, (38, 34, 28))
        y += int(h * 0.11)
    CACHE[key] = img
    return img


def scene_photo(t):
    L = layer()
    d = ImageDraw.Draw(L)

    p0 = ease_out(seq(t, 0.05, 0.7))
    if p0 > 0:
        draw_tracked(d, (150, 168 + (1 - p0) * 18), "拍照讲题", font("body", 26), (*GREEN, int(255 * p0)), 3, anchor="lm")
        d.text((150, 205 + (1 - p0) * 22), "不会的题，拍下来", font=font("head", 72), fill=(*INK, int(255 * p0)), anchor="lt")
        d.text((150, 296 + (1 - p0) * 22), "手机一拍，电脑上分步讲清楚", font=font("body", 30), fill=(*MUTED, int(255 * p0)), anchor="lt")

    # 手机
    p1 = ease_out(seq(t, 0.2, 0.85))
    phone_x = 170 + (1 - p1) * -60
    phone_y = 330
    pw, ph = 380, 640
    if p1 > 0:
        body = Image.new("RGBA", (pw + 60, ph + 60), (0, 0, 0, 0))
        bd = ImageDraw.Draw(body)
        bd.rounded_rectangle((30, 30, 30 + pw, 30 + ph), 52, fill=DARK, outline=(0, 0, 0), width=1)
        bd.rounded_rectangle((44, 44, 44 + pw - 28, 44 + ph - 28), 40, fill=(253, 251, 245))
        bd.rounded_rectangle((44 + pw / 2 - 60, 52, 44 + pw / 2 + 32, 66), 8, fill=DARK)
        sh = Image.new("RGBA", body.size, (0, 0, 0, 0))
        sd = ImageDraw.Draw(sh)
        sd.rounded_rectangle((30, 44, 30 + pw, 44 + ph), 52, fill=(40, 30, 18, 90))
        sh = sh.filter(ImageFilter.GaussianBlur(26))
        L.alpha_composite(sh, (int(phone_x - 30), int(phone_y - 30)))
        L.alpha_composite(with_alpha(body, int(255 * p1)), (int(phone_x - 30), int(phone_y - 30)))

        paper = photo_paper(pw - 110, 300)
        L.alpha_composite(with_alpha(paper, int(255 * p1)), (int(phone_x + 55), int(phone_y + 96)))

        # 取景框
        fr = (phone_x + 44, phone_y + 80, phone_x + pw - 28, phone_y + 430)
        d.rounded_rectangle(fr, 20, outline=(190, 182, 168, int(150 * p1)), width=2)
        for cx, cy2, sx, sy in [(fr[0] + 14, fr[1] + 14, 1, 1), (fr[2] - 14, fr[1] + 14, -1, 1),
                                (fr[0] + 14, fr[3] - 14, 1, -1), (fr[2] - 14, fr[3] - 14, -1, -1)]:
            d.line((cx, cy2, cx + 26 * sx, cy2), fill=(*GREEN, int(200 * p1)), width=4)
            d.line((cx, cy2, cx, cy2 + 26 * sy), fill=(*GREEN, int(200 * p1)), width=4)

        # 快门
        scx, scy = phone_x + pw / 2, phone_y + ph - 92
        d.ellipse((scx - 46, scy - 46, scx + 46, scy + 46), outline=(200, 194, 182, int(200 * p1)), width=3)
        press = 1 - 0.18 * ease_out(seq(t, 1.55, 0.12)) * (1 - ease_out(seq(t, 1.67, 0.2)))
        d.ellipse((scx - 34 * press, scy - 34 * press, scx + 34 * press, scy + 34 * press), fill=(255, 255, 255, int(230 * p1)))

    # 闪光
    flash = ease_out(seq(t, 1.62, 0.1)) * (1 - ease_out(seq(t, 1.72, 0.35)))
    if flash > 0.01:
        fl = Image.new("RGBA", (pw, 380), (255, 255, 255, int(235 * flash)))
        L.alpha_composite(fl, (int(phone_x + 44), int(phone_y + 80)))

    # 对话卡
    p2 = ease_out(seq(t, 0.45, 0.85))
    chat_x, chat_y, cw, chh = 820, 330, 940, 600
    if p2 <= 0:
        return L
    paste_card(L, card(cw, chh), chat_x, chat_y, int(255 * p2))
    d.rounded_rectangle((chat_x, chat_y, chat_x + cw, chat_y + chh), 26, fill=(255, 253, 249, 0))
    d.text((chat_x + 44, chat_y + 40), "讲题", font=font("head", 26), fill=(*MUTED, int(255 * p2)), anchor="lm")
    d.text((chat_x + 110, chat_y + 40), "物理", font=font("body", 22), fill=(*GREEN, int(255 * p2)), anchor="lm")

    # 照片飞行
    thumb_w, thumb_h = 250, 170
    thumb = photo_paper(thumb_w, thumb_h)
    start = (phone_x + pw / 2, phone_y + 250)
    end = (chat_x + cw - 190, chat_y + 150)
    ctrl = ((start[0] + end[0]) / 2, min(start[1], end[1]) - 150)
    fp = seq(t, 2.0, 0.85)
    if fp <= 0:
        landed = None
    elif fp < 1:
        q = ease_in_out(fp)
        x = (1 - q) ** 2 * start[0] + 2 * (1 - q) * q * ctrl[0] + q * q * end[0]
        y = (1 - q) ** 2 * start[1] + 2 * (1 - q) * q * ctrl[1] + q * q * end[1]
        s = lerp(1.0, 0.72, q)
        tw, th = int(thumb_w * s), int(thumb_h * s)
        im = with_alpha(thumb.resize((tw, th), Image.LANCZOS), int(255 * min(1, fp * 3)))
        L.alpha_composite(im, (int(x - tw / 2), int(y - th / 2)))
    else:
        landed = True

    # 用户气泡（照片落位）
    if t > 2.8:
        bp = ease_out(seq(t, 2.8, 0.3))
        bx, by = chat_x + cw - 44 - 250, chat_y + 96
        d.rounded_rectangle((bx - 24, by - 16, bx + 250 + 24, by + 170 + 18), 20, fill=(*GREEN_L, int(235 * bp)))
        L.alpha_composite(with_alpha(thumb, int(255 * bp)), (int(bx), int(by)))
        d.text((bx + 250, by + 170 + 26), "刚刚", font=font("body", 18), fill=(*MUTED, int(200 * bp)), anchor="rt")

    # 助手回答
    ap = ease_out(seq(t, 2.8, 0.4))
    if ap > 0:
        d.ellipse((chat_x + 58, chat_y + 248, chat_x + 102, chat_y + 292), fill=(*GREEN_L, int(255 * ap)))
        d.text((chat_x + 80, chat_y + 270), "师", font=font("head", 22), fill=(*GREEN, int(255 * ap)), anchor="mm")
        d.text((chat_x + 116, chat_y + 270), "老师", font=font("body", 20), fill=(*MUTED, int(255 * ap)), anchor="lm")

    ty = chat_y + 336
    caret_x = None
    caret_y = None
    for parts, delay in CHAT_LINES:
        lp = ease_out(seq(t, 2.9 + delay, 0.45))
        if lp <= 0:
            continue
        draw_rich(d, chat_x + 116, ty, parts, "body", 27, (*INK_SOFT, int(255 * lp)))
        if lp > 0.55:
            caret_x = chat_x + 116 + rich_width(d, parts, "body", 27)
            caret_y = ty
        ty += 48
    caret = (math.sin(t * 6) + 1) / 2
    if caret_x is not None:
        d.rectangle((caret_x + 5, caret_y - 13, caret_x + 9, caret_y + 13), fill=(*GREEN, int(210 * (0.35 + 0.65 * caret))))
    return L


# ---------------------------------------------------------------- 场景：错题本
MISTAKES = [
    ("物理", "斜面上的摩擦力方向总判断反", "11/30", GREEN, GREEN_L),
    ("英语", "主旨题两个选项都对，怎么排除？", "11/29", RED, RED_L),
    ("历史", "材料题怎么分层才不漏点？", "11/28", (122, 90, 58), (243, 235, 223)),
]


def fake_qr(size=300):
    key = ("qr", size)
    if key in CACHE:
        return CACHE[key]
    rng = np.random.default_rng(7)
    n = 25
    cell = size // n
    img = Image.new("RGBA", (size, size), (255, 255, 255, 255))
    d = ImageDraw.Draw(img)
    grid = rng.random((n, n)) > 0.52
    for y in range(n):
        for x in range(n):
            if grid[y][x]:
                d.rectangle((x * cell, y * cell, (x + 1) * cell - 1, (y + 1) * cell - 1), fill=(26, 24, 20, 255))
    for ox, oy in [(0, 0), (n - 7, 0), (0, n - 7)]:
        d.rectangle((ox * cell, oy * cell, (ox + 7) * cell, (oy + 7) * cell), fill=(255, 255, 255, 255))
        d.rectangle((ox * cell, oy * cell, (ox + 7) * cell - 1, (oy + 7) * cell - 1), outline=(26, 24, 20, 255), width=cell)
        d.rectangle(((ox + 2) * cell, (oy + 2) * cell, (ox + 5) * cell - 1, (oy + 5) * cell - 1), fill=(26, 24, 20, 255))
    CACHE[key] = img
    return img


def scene_mistakes(t):
    L = layer()
    d = ImageDraw.Draw(L)

    p0 = ease_out(seq(t, 0.05, 0.7))
    if p0 > 0:
        draw_tracked(d, (150, 168 + (1 - p0) * 18), "错题本", font("body", 26), (*GREEN, int(255 * p0)), 3, anchor="lm")
        d.text((150, 205 + (1 - p0) * 22), "错题自动归档", font=font("head", 72), fill=(*INK, int(255 * p0)), anchor="lt")
        d.text((150, 296 + (1 - p0) * 22), "手机拍的、电脑讲的，共用一份记录", font=font("body", 30), fill=(*MUTED, int(255 * p0)), anchor="lt")

    cards = [(150, 388, -1.6), (176, 552, 0.8), (150, 716, -0.7)]
    cw, chh = 690, 150
    for i, (label, question, date, fg, bg) in enumerate(MISTAKES):
        ap = ease_out(seq(t, 0.25 + i * 0.16, 0.7))
        if ap <= 0:
            continue
        sprite = Image.new("RGBA", (cw + 90, chh + 90), (0, 0, 0, 0))
        sd = ImageDraw.Draw(sprite)
        sd.rounded_rectangle((45, 45, 45 + cw, 45 + chh), 20, fill=CARD, outline=LINE, width=2)
        tw, th = tag(sd, 45 + 24, 45 + 20, label, fg, bg, 20)
        sd.text((45 + cw - 26, 45 + 38), date, font=font("body", 20), fill=MUTED, anchor="rm")
        f = font("body", 25)
        lines = wrap_cjk(question, f, cw - 60, sd)
        for j, ln in enumerate(lines[:2]):
            sd.text((45 + 24, 45 + 80 + j * 34), ln, font=f, fill=INK_SOFT, anchor="lm")
        sprite = sprite.rotate(-cards[i][2], resample=Image.BICUBIC, expand=True)
        x = cards[i][0] + (1 - ap) * 40
        y = cards[i][1] - (1 - ap) * 24
        L.alpha_composite(with_alpha(sprite, int(255 * ap)), (int(x - 45), int(y - 45)))

    # 同步动线
    pth = ease_out(seq(t, 0.9, 0.6))
    if pth > 0 and t > 1.15:
        ly = 620
        d.line((885, ly, 1075, ly), fill=(*LINE, int(255 * pth)), width=3)
        for k in range(3):
            prog = (t * 0.55 + k / 3) % 1.0
            px = lerp(885, 1075, prog)
            a = int(210 * pth * (1 - abs(prog - 0.5) * 1.2))
            d.ellipse((px - 5, ly - 5, px + 5, ly + 5), fill=(*GREEN, max(0, a)))

    # 二维码卡
    p2 = ease_out(seq(t, 0.6, 0.75))
    if p2 > 0:
        qx, qy, qw, qh = 1120, 330, 400, 470
        paste_card(L, card(qw, qh), qx, qy, int(255 * p2))
        qr = fake_qr(300)
        L.alpha_composite(with_alpha(qr, int(255 * p2)), (int(qx + 50), int(qy + 50)))
        d.text((qx + qw / 2, qy + 400), "扫码连手机", font=font("head", 26), fill=(*INK, int(255 * p2)), anchor="mm")
        d.text((qx + qw / 2, qy + 438), "拍完直接进工作台", font=font("body", 20), fill=(*MUTED, int(255 * p2)), anchor="mm")
    return L


# ---------------------------------------------------------------- 场景：结尾
def scene_cta(t):
    L = layer()
    d = ImageDraw.Draw(L)

    p0 = ease_out_back(seq(t, 0.05, 0.7))
    if p0 > 0:
        s = int(96 * (0.6 + 0.4 * p0))
        tile = Image.new("RGBA", (s, s), (0, 0, 0, 0))
        td = ImageDraw.Draw(tile)
        td.rounded_rectangle((0, 0, s - 1, s - 1), int(s * 0.26), fill=GREEN)
        td.text((s / 2, s / 2 + 2), "∑", font=font("head", int(s * 0.56)), fill=(244, 248, 242), anchor="mm")
        L.alpha_composite(tile, (960 - s // 2, 210))

    p1 = ease_out(seq(t, 0.3, 0.8))
    if p1 > 0:
        d.text((960, 400 + (1 - p1) * 20), "每天 18:00，陪你学", font=font("head", 78), fill=(*INK, int(255 * p1)), anchor="mm")
        d.text((960, 490 + (1 - p1) * 16), "高中全科 · 拍照讲题 · 错题本", font=font("body", 32), fill=(*MUTED, int(255 * p1)), anchor="mm")

    p2 = ease_out(seq(t, 0.85, 0.7))
    if p2 > 0:
        label = "github.com/harry-0818/study-workbench"
        f = font("mono", 30)
        w = text_w(d, label, f) + 90
        box = (960 - w / 2, 590, 960 + w / 2, 590 + 76)
        pill(d, box, (*DARK, int(255 * p2)))
        d.text((960, 628), label, font=f, fill=(247, 243, 234, int(255 * p2)), anchor="mm")

    chips = ["本地运行 · 数据不出门", "手机扫码即用", "MIT License"]
    total = 0
    f = font("body", 24)
    for c in chips:
        total += text_w(d, c, f) + 56
    total += 16 * (len(chips) - 1)
    x = 960 - total / 2
    for i, c in enumerate(chips):
        p3 = ease_out(seq(t, 1.5 + i * 0.12, 0.5))
        if p3 > 0:
            w = text_w(d, c, f) + 56
            y = 720 - (1 - p3) * 14
            d.rounded_rectangle((x, y, x + w, y + 54), 27, fill=(255, 253, 249, int(255 * p3)), outline=(*LINE, int(255 * p3)), width=2)
            d.text((x + w / 2, y + 27), c, font=f, fill=(*INK_SOFT, int(255 * p3)), anchor="mm")
        x += text_w(d, c, f) + 56 + 16

    p4 = ease_out(seq(t, 2.4, 0.8))
    if p4 > 0:
        d.text((960, 900), "把不会的题，变成会的题", font=font("body", 26), fill=(*MUTED, int(190 * p4)), anchor="mm")
    return L


# ---------------------------------------------------------------- 时间线
SCENES = [
    (0.0, 3.0, scene_intro),
    (3.0, 9.2, scene_dashboard),
    (9.2, 15.8, scene_photo),
    (15.8, 20.8, scene_mistakes),
    (20.8, 26.5, scene_cta),
]
FADE = 0.34


def render_frame(t):
    base = background().convert("RGBA")
    for start, end, fn in SCENES:
        if t < start or t > end:
            continue
        a = 1.0
        if t < start + FADE:
            a = (t - start) / FADE
        if t > end - FADE:
            a = min(a, (end - t) / FADE)
        if a <= 0.002:
            continue
        L = fn(t - start)
        dy = int((1 - a) * 26) if t < start + FADE else 0
        if a < 1:
            L = with_alpha(L, int(255 * a))
        base.alpha_composite(L, (0, dy))
    return base.convert("RGB")



# ---------------------------------------------------------------- 声音与编码
def build_audio(path):
    import wave

    sr = 44100
    n = int(DURATION * sr)
    t = np.arange(n) / sr
    mix_ = np.zeros(n, dtype=np.float64)

    for i, f0 in enumerate([65.41, 130.81, 196.0, 329.63, 493.88]):
        detune = 1 + (i - 2) * 0.0006
        amp = 0.048 if f0 < 300 else 0.024
        mix_ += amp * np.sin(2 * np.pi * f0 * detune * t + i * 0.7)
        mix_ += amp * 0.3 * np.sin(2 * np.pi * f0 * 2 * t)
    mix_ *= 0.85 + 0.15 * np.sin(2 * np.pi * 0.07 * t)

    env = np.ones(n)
    fi, fo = int(2.2 * sr), int(3.4 * sr)
    env[:fi] = np.linspace(0, 1, fi) ** 2
    env[-fo:] = np.linspace(1, 0, fo) ** 2
    mix_ *= env

    def add_tone(at, freq, dur, amp):
        start = int(at * sr)
        if start >= n:
            return
        ln = min(int(dur * sr), n - start)
        tt = np.arange(ln) / sr
        seg = amp * np.sin(2 * np.pi * freq * tt) * np.exp(-tt / (dur * 0.32))
        mix_[start:start + ln] += seg

    def add_noise(at, dur, amp, bright=1.0):
        start = int(at * sr)
        if start >= n:
            return
        ln = min(int(dur * sr), n - start)
        rng = np.random.default_rng(int(at * 1000) % 9999)
        noise = rng.normal(0, 1, ln)
        noise = np.diff(noise, prepend=0) * bright
        envn = np.exp(-np.arange(ln) / (dur * sr * 0.28))
        mix_[start:start + ln] += amp * noise * envn

    for at in (5.3, 6.35, 7.4, 8.45):
        add_tone(at, 1180, 0.09, 0.035)
    for at in (3.0, 9.2, 15.8, 20.8):
        add_noise(at, 0.45, 0.02, 0.6)
    add_noise(10.82, 0.06, 0.05, 1.4)
    add_tone(10.82, 2400, 0.04, 0.02)

    peak = float(np.max(np.abs(mix_))) or 1.0
    mix_ = mix_ / peak * 0.42

    left = mix_
    right = np.roll(mix_, int(0.006 * sr)) * 0.98
    stereo = np.stack([left, right], axis=1)
    data = np.clip(stereo, -1, 1)
    pcm = (data * 32767).astype(np.int16)
    with wave.open(path, "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(pcm.tobytes())
    print(f"audio: peak={np.max(np.abs(data)):.2f} rms={np.sqrt(np.mean(data**2)):.3f}")


def ffmpeg_path():
    try:
        import imageio_ffmpeg
        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        import shutil
        found = shutil.which("ffmpeg")
        if found:
            return found
        raise SystemExit("需要 ffmpeg：pip install imageio-ffmpeg 或 brew install ffmpeg")


def render_video():
    import subprocess

    ffmpeg = ffmpeg_path()
    frames_dir = os.path.join(OUT, "frames")
    os.makedirs(frames_dir, exist_ok=True)
    total = int(round(DURATION * FPS))
    for i in range(total):
        path = os.path.join(frames_dir, f"f_{i:05d}.png")
        if os.path.exists(path):
            continue
        render_frame(i / FPS).save(path, compress_level=1)
        if i % 120 == 0:
            print(f"frame {i}/{total}", flush=True)
    print("frames done", flush=True)

    wav = os.path.join(OUT, "audio.wav")
    build_audio(wav)

    mp4 = os.path.join(OUT, "study-workbench-promo.mp4")
    subprocess.run([
        ffmpeg, "-y", "-hide_banner", "-loglevel", "error",
        "-framerate", str(FPS), "-i", os.path.join(frames_dir, "f_%05d.png"),
        "-i", wav,
        "-c:v", "libx264", "-preset", "medium", "-crf", "20", "-pix_fmt", "yuv420p",
        "-movflags", "+faststart", "-c:a", "aac", "-b:a", "128k", "-shortest", mp4,
    ], check=True)
    print("mp4:", mp4, flush=True)

    render_frame(12.0).save(os.path.join(OUT, "cover.png"))

    teaser = os.path.join(OUT, "teaser.gif")
    subprocess.run([
        ffmpeg, "-y", "-hide_banner", "-loglevel", "error",
        "-ss", "10.3", "-t", "5.3", "-i", mp4,
        "-vf", "fps=12,scale=680:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5",
        "-loop", "0", teaser,
    ], check=True)
    print("gif:", teaser, flush=True)
    print("size:", {os.path.basename(f): round(os.path.getsize(f) / 1e6, 2) for f in (mp4, teaser)})


def main():
    os.makedirs(OUT, exist_ok=True)
    if len(sys.argv) >= 2 and sys.argv[1] == "still":
        t = float(sys.argv[2]) if len(sys.argv) > 2 else 5.0
        render_frame(t).save(os.path.join(OUT, f"still-{t:.1f}.png"))
        print("saved", os.path.join(OUT, f"still-{t:.1f}.png"))
        return
    if len(sys.argv) >= 2 and sys.argv[1] == "video":
        render_video()
        return
    print(__doc__)


if __name__ == "__main__":
    main()
