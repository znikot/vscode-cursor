import math
from PIL import Image, ImageDraw

S = 1024
SS = 4  # supersampling factor for smooth edges
W = S * SS
img = Image.new("RGBA", (W, W), (0, 0, 0, 0))
d = ImageDraw.Draw(img)

# Rounded square background with a vertical gradient.
radius = int(W * 0.22)
bg = Image.new("RGBA", (W, W), (0, 0, 0, 0))
grad = Image.new("RGBA", (W, W))
gd = ImageDraw.Draw(grad)
top = (58, 84, 120)
bottom = (22, 28, 40)
for y in range(W):
    t = y / (W - 1)
    color = tuple(int(top[i] + (bottom[i] - top[i]) * t) for i in range(3)) + (255,)
    gd.line([(0, y), (W, y)], fill=color)
mask = Image.new("L", (W, W), 0)
md = ImageDraw.Draw(mask)
md.rounded_rectangle([0, 0, W - 1, W - 1], radius=radius, fill=255)
bg.paste(grad, (0, 0), mask)
img.alpha_composite(bg)

# A four-point sparkle.
cx, cy = W / 2, W / 2
outer = W * 0.40
inner = W * 0.075
points = []
for i in range(8):
    angle = -math.pi / 2 + i * math.pi / 4
    r = outer if i % 2 == 0 else inner
    points.append((cx + r * math.cos(angle) * 0.92, cy + r * math.sin(angle) * 0.92))

glow = Image.new("RGBA", (W, W), (0, 0, 0, 0))
gdw = ImageDraw.Draw(glow)
for i in range(10, 0, -1):
    scale = 1 + i * 0.035
    pts = [(cx + (x - cx) * scale, cy + (y - cy) * scale) for x, y in points]
    gdw.polygon(pts, fill=(255, 244, 214, int(10 * (1 - i / 12))))
img.alpha_composite(glow)

sparkle = Image.new("RGBA", (W, W), (0, 0, 0, 0))
sd = ImageDraw.Draw(sparkle)
sd.polygon(points, fill=(255, 250, 236, 255))
img.alpha_composite(sparkle)

# Small companion sparkle, bottom right.
sx, sy = W * 0.755, W * 0.755
small = []
for i in range(8):
    angle = -math.pi / 2 + i * math.pi / 4
    r = W * 0.115 if i % 2 == 0 else W * 0.022
    small.append((sx + r * math.cos(angle), sy + r * math.sin(angle)))
sd.polygon(small, fill=(203, 220, 245, 255))

img = img.resize((S, S), Image.LANCZOS)
img.save("media/icon.png")
print("wrote media/icon.png")
