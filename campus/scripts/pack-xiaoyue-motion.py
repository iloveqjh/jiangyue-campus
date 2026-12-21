import json
import math
import sys
from pathlib import Path
from statistics import median

from PIL import Image, ImageChops, ImageDraw, ImageFilter


source = Path(sys.argv[1])
timing_only = '--timing-only' in sys.argv
manifest = json.loads((source / 'motion.json').read_text(encoding='utf-8-sig'))
project = Path(__file__).resolve().parents[1]
package = project / 'src/pages/assistant-motion'
textures = package / 'static'
textures.mkdir(parents=True, exist_ok=True)

POSES = {
    'idle': ['neutral', 'blink'],
    'greet': ['neutral', 'happy'],
    'tap': ['neutral', 'wow'],
    'listen': ['speaking'],
    'think': ['think'],
    'check': ['neutral', 'reading'],
    'reply': ['neutral', 'blink', 'speaking'],
    'look': ['neutral', 'look-left', 'look-right'],
    'success': ['neutral', 'happy'],
    'sorry': ['neutral', 'sad'],
    'sleep': ['sleep'],
    'wake': ['sleep', 'wow', 'neutral'],
    'celebrate': ['neutral', 'happy'],
    'bye': ['neutral', 'happy'],
}
INK = (57, 29, 68, 255)
FACE_BOX = (358, 414, 658, 654)
FACE_COLUMNS = 4
BODY_SIDE = 1254


def encode_body(body):
    """One continuous full-resolution silhouette, including while rotated on iOS."""
    assert body.size == (BODY_SIDE, BODY_SIDE)
    # Only the low-frequency, face-free colour field can be sampled more sparsely.
    # Keep the original alpha coverage at every contour pixel. RGBA resize uses
    # premultiplied colour, so transparent pixels cannot bleed into the crescent.
    grid = BODY_SIDE // 2
    material = body.resize((grid, grid), Image.Resampling.LANCZOS).resize(body.size, Image.Resampling.BICUBIC)
    # Snap only the near-transparent noise and the nearly opaque interior
    # to the two dominant alpha values in the approved artwork.
    alpha = body.getchannel('A').point(lambda v: 0 if v <= 4 else 253 if v >= 250 else v)
    material.putalpha(alpha)
    material.paste((0, 0, 0, 0), mask=alpha.point(lambda v: 0 if v else 255))
    return material


def soften_lower_shading(image):
    """Smooth the lower gradient without filtering the face or blending in a matte."""
    alpha = image.getchannel('A')
    red, green, blue, _ = image.split()
    gradient_blur = ImageFilter.GaussianBlur(image.width * .0048)
    premultiplied = [ImageChops.multiply(channel, alpha).filter(gradient_blur) for channel in (red, green, blue)]
    color = Image.merge('RGBa', (*premultiplied, alpha.filter(gradient_blur))).convert('RGBA')
    color.putalpha(alpha)
    mask = Image.new('L', (1, image.height))
    for y in range(image.height):
        t = max(0, min(1, (y / image.height - .55) / .12))
        mask.putpixel((0, y), round(255 * t * t * (3 - 2 * t)))
    return Image.composite(color, image, mask.resize(image.size))


def separate_original_face(original):
    """Restore the source pixels for the original eyes and smile at rest."""
    body = original.copy()
    source_pixels = original.load()
    for left, top, right, bottom in [(391, 449, 621, 554), (449, 572, 565, 617)]:
        region = original.crop((left, top, right, bottom))
        fill = region.copy()
        mask = Image.new('L', region.size)
        for x in range(left, right):
            upper = [median(source_pixels[x, y][channel] for y in range(top - 8, top - 2)) for channel in range(3)]
            lower = [median(source_pixels[x, y][channel] for y in range(bottom + 2, bottom + 8)) for channel in range(3)]
            for y in range(top, bottom):
                t = (y - top) / (bottom - top - 1)
                pixel = source_pixels[x, y]
                rgb = tuple(round(a * (1 - t) + b * t) for a, b in zip(upper, lower))
                at = (x - left, y - top)
                fill.putpixel(at, (*rgb, pixel[3]))
                if max(estimate - actual for estimate, actual in zip(rgb, pixel[:3])) > 45:
                    mask.putpixel(at, 255)
        mask = mask.filter(ImageFilter.MaxFilter(9)).filter(ImageFilter.GaussianBlur(2))
        body.paste(Image.composite(fill, region, mask), (left, top))
    # Feather outside the features so resampling never exposes an artificial rim.
    face = original.copy()
    face_mask = Image.new('L', original.size)
    left, top, right, bottom = FACE_BOX
    ImageDraw.Draw(face_mask).rectangle((left + 16, top + 16, right - 16, bottom - 16), fill=255)
    face.putalpha(face_mask.filter(ImageFilter.GaussianBlur(5)))
    return body, face


def draw_pose(blank, pose):
    image = blank.copy()
    draw = ImageDraw.Draw(image)
    dx, dy = {'think': (19, -19), 'look-left': (-19, -8), 'look-right': (19, -8), 'sad': (0, 12)}.get(pose, (0, 0))
    for index, x in enumerate((430 + dx, 584 + dx)):
        y = 504 + dy
        if pose == 'happy':
            draw.arc((x - 24, y - 16, x + 24, y + 22), 196, 344, fill=INK, width=9)
        elif pose == 'sleep':
            draw.arc((x - 24, y - 17, x + 24, y + 11), 10, 170, fill=INK, width=9)
        elif pose == 'blink':
            draw.ellipse((x - 22, y - 7, x + 22, y + 7), fill=INK)
        elif pose == 'sad':
            draw.rounded_rectangle((x - 22, y - 15, x + 22, y + 20), radius=15, fill=INK)
        else:
            height = 30 if pose == 'think' and index == 0 else 48 if pose == 'wow' else 44
            draw.ellipse((x - 24, y - height, x + 24, y + height), fill=INK)
    x, y = 507 + dx * .45, 583 + dy * .48
    if pose == 'blink':
        return image
    if pose == 'wow':
        draw.ellipse((x - 20, y - 23, x + 20, y + 23), fill=INK)
    elif pose == 'think':
        draw.line((x - 13, y + 6, x + 14, y + 1), fill=INK, width=8)
    elif pose == 'sad':
        draw.arc((x - 23, y + 3, x + 23, y + 31), 203, 337, fill=INK, width=8)
    elif pose == 'sleep':
        draw.arc((x - 19, y - 7, x + 19, y + 14), 14, 166, fill=INK, width=8)
    elif pose == 'happy':
        draw.rounded_rectangle((x - 36, y - 6, x + 36, y + 29), radius=17, fill=INK)
        draw.rounded_rectangle((x - 15, y + 15, x + 15, y + 24), radius=4, fill=(184, 108, 154, 255))
    else:
        draw.arc((x - 47, y - 36, x + 47, y + 19), 20, 160, fill=INK, width=12)
    return image


def face_patch(image, box):
    patch = image.crop(box)
    mask = Image.new('L', patch.size)
    ImageDraw.Draw(mask).rectangle((9, 9, patch.width - 10, patch.height - 10), fill=255)
    patch.putalpha(ImageChops.multiply(patch.getchannel('A'), mask.filter(ImageFilter.GaussianBlur(2))))
    return patch


def sample(action, u):
    """Motion from the approved action package, in its original 384-unit coordinates."""
    def bump(center, width):
        return math.exp(-((u - center) / width) ** 2)

    def ease(start, end):
        t = max(0, min(1, (u - start) / (end - start)))
        return t * t * (3 - 2 * t)

    wave = math.sin(math.tau * u)
    x = y = angle = 0
    sx = sy = 1
    pose = 'neutral'
    if action == 'idle':
        # Hover without stretching the outline. Let the glint lag behind on the rise.
        y = -5.8 * wave
        pose = 'blink' if .44 < u < .474 else 'neutral'
    elif action == 'greet':
        envelope = min(1, max(0, (u - .06) / .14), max(0, (.98 - u) / .16))
        y, angle = 4 * bump(.10, .06) - 21 * bump(.32, .14) + 5 * bump(.56, .1), -8 * envelope * wave
        pose = 'happy' if .23 < u < .73 else 'neutral'
    elif action == 'tap':
        press, rebound, land = bump(.14, .085), bump(.34, .115), bump(.57, .095)
        sy = 1 - .086 * press + .052 * rebound - .022 * land
        sx = 1 / sy
        y = 11 * press - 19 * rebound + 4 * land
        angle = -3 * press + 7 * rebound - 2.5 * land
        pose = 'wow' if .10 < u < .45 else 'neutral'
    elif action == 'listen':
        # Explicit preview only. Never start listening from a text event.
        y, angle, sx, pose = 6 + 4 * wave, -7 + 2 * wave, 1 + .015 * wave, 'speaking'
    elif action == 'think':
        y, angle, pose = -4 + 4 * wave, 7 + 2 * wave, 'think'
    elif action == 'check':
        reading = ease(.02, .21) * (1 - ease(.73, .98))
        scan = bump(.36, .07) + bump(.64, .07)
        x, y, angle = -6 * reading, 11 * reading + 4 * scan, -4 * reading - 1.2 * scan
        pose = 'reading' if .12 < u < .86 else 'neutral'
    elif action == 'reply':
        nod = ease(0, .21) * (1 - ease(.21, .49))
        lift = ease(.28, .50) * (1 - ease(.62, 1))
        y, angle = 10 * nod - 5 * lift, -2.5 * nod
        pose = 'blink' if .14 < u < .25 else 'speaking' if .32 < u < .50 or .56 < u < .74 else 'neutral'
    elif action == 'look':
        x = 17 * (bump(.6, .14) - bump(.26, .14))
        angle = -x * .41
        if .14 < u < .39:
            pose = 'look-left'
        elif .46 < u < .76:
            pose = 'look-right'
    elif action == 'success':
        y = -23 * bump(.34, .12) - 12 * bump(.64, .1)
        pose = 'happy' if .18 < u < .83 else 'neutral'
    elif action == 'sorry':
        bend = math.sin(math.pi * u)
        y, angle, sy = 18 * bend, 8 * bend, 1 - .045 * bend
        pose = 'sad' if .14 < u < .87 else 'neutral'
    elif action == 'sleep':
        y, angle, sy, pose = 8 + 3 * wave, 8, .95 + .018 * wave, 'sleep'
    elif action == 'wake':
        y, angle = 8 * (1 - u) - 19 * bump(.48, .14) + 4 * bump(.68, .09), 8 * (1 - u)
        sy = 1 - .05 * (1 - ease(.10, .45))
        pose = 'sleep' if u < .29 else 'wow' if u < .60 else 'neutral'
    elif action == 'celebrate':
        envelope = math.sin(math.pi * u)
        x, y, angle = 10 * wave * envelope, -27 * bump(.5, .18), 16 * math.sin(2 * math.tau * u) * envelope
        pose = 'happy' if .12 < u < .90 else 'neutral'
    elif action == 'bye':
        bend = math.sin(math.pi * u)
        x, y, angle = 13 * bend, 6 * bend, 13 * bend * (.61 + .39 * math.sin(5 * math.pi * u))
        pose = 'happy' if .2 < u < .80 else 'neutral'
    return x, y, angle, sx, sy, pose


if not timing_only:
    with Image.open(source / 'approved-original.png') as still:
        reference = soften_lower_shading(still.convert('RGBA'))
    body, original_face = separate_original_face(reference)
    reference.resize((208, 208), Image.Resampling.LANCZOS).save(
        project / 'src/static/assistant/xiaoyue-portrait.png', optimize=True)
    encode_body(body).save(textures / 'body.png', optimize=True)
    if (textures / 'body.png').stat().st_size > 200_000:
        raise ValueError('The motion body exceeds the WeChat media budget')

pose_names = sorted({pose for names in POSES.values() for pose in names})
face_rows = math.ceil(len(pose_names) / FACE_COLUMNS)
left, top, right, bottom = FACE_BOX
cell_width, cell_height = right - left, bottom - top
if not timing_only:
    face = Image.new('RGBA', reference.size)
    eyes = (358, 420, 658, 568)
    mouth = (434, 558, 581, 633)
    sheet = Image.new('RGBA', (cell_width * FACE_COLUMNS, cell_height * face_rows))
    for i, pose in enumerate(pose_names):
        if pose == 'neutral':
            expression = original_face
        elif pose in ('reading', 'speaking'):
            expression = face.copy()
            dx, dy = (-19, 9) if pose == 'reading' else (0, 0)
            expression.alpha_composite(face_patch(original_face, eyes), (eyes[0] + dx, eyes[1] + dy))
            if pose == 'reading':
                expression.alpha_composite(original_face.crop(mouth), mouth[:2])
            else:
                ImageDraw.Draw(expression).ellipse((481, 580, 537, 611), fill=INK)
        else:
            expression = draw_pose(face, pose)
        if pose == 'blink':
            expression.alpha_composite(original_face.crop(mouth), mouth[:2])
        sheet.paste(expression.crop(FACE_BOX), (i % FACE_COLUMNS * cell_width, i // FACE_COLUMNS * cell_height))
    sheet.save(textures / 'expressions.png', optimize=True)


def expression_offset(pose):
    i = pose_names.index(pose)
    return f'translate({-(i % FACE_COLUMNS) * 100 / FACE_COLUMNS:.5f}%, {-(i // FACE_COLUMNS) * 100 / face_rows:.5f}%)'


# Keep eye reflections inside the open-eye cells. Nothing moves independently
# of the expression atlas, including during a blink or a change of direction.
glints = []
for pose, (dx, dy) in {
    'neutral': (0, 0), 'speaking': (0, 0), 'reading': (-19, 9),
    'look-left': (-19, -8), 'look-right': (19, -8), 'think': (19, -19), 'wow': (0, 0),
}.items():
    cell = pose_names.index(pose)
    x = (cell % FACE_COLUMNS * cell_width + 423 + dx - left) / (FACE_COLUMNS * cell_width)
    y = (cell // FACE_COLUMNS * cell_height + 489 + dy - top) / (face_rows * cell_height)
    glints.append(f"  {{ left: '{x:.5%}', top: '{y:.5%}' }},")

metadata = []
face_x = face_y = BODY_SIDE
styles = [
    '/* Generated from the Xiaoyue expression atlas and motion timing. */',
    f'.yue-expression-window {{ left: {left / face_x:.5%}; top: {top / face_y:.5%}; width: {(right-left) / face_x:.5%}; height: {(bottom-top) / face_y:.5%}; }}',
    f'.yue-expression {{ width: {FACE_COLUMNS * 100}%; height: {face_rows * 100}%; transform: {expression_offset("neutral")}; }}',
    f'@media (prefers-reduced-motion: reduce) {{ .yue-motion--ready .yue-expression {{ transform: {expression_offset("neutral")} !important; }} }}',
]
for action in manifest['actions']:
    name = action['id']
    if name not in POSES:
        continue
    duration = {'check': 2400, 'reply': 900}.get(name, action['durationMs'])
    frames = round(duration * manifest['fps'] / 1000)
    poses = POSES[name]
    preview_duration = 0 if action['loop'] and name != 'listen' else duration
    label = '倾听演示' if name == 'listen' else action['label']
    metadata.append(f"  {name}: {{ label: '{label}', duration: {preview_duration} }},")
    samples = [sample(name, min(frame / (frames if action['loop'] else frames - 1), 1)) for frame in range(frames + 1)]
    loop = 'infinite' if action['loop'] else 'both'
    selector = f'.yue-motion--{name}.yue-motion--playing'
    styles.append(f'{selector} .yue-motion-body {{ animation: yue-body-{name} {duration}ms linear {loop}; }}')
    styles.append(f'@keyframes yue-body-{name} {{')
    for frame, (x, y, angle, sx, sy, _) in enumerate(samples):
        styles.append(f'  {frame * 100 / frames:.5f}% {{ transform: translate({x / 3.84:.4f}%, {y / 3.84:.4f}%) rotate({angle * .86:.4f}deg) scale({sx:.5f}, {sy:.5f}); }}')
    styles.append('}')
    if len(poses) == 1:
        styles.append(f'{selector} .yue-expression {{ transform: {expression_offset(poses[0])}; }}')
        continue
    styles.append(f'{selector} .yue-expression {{ animation: yue-face-{name} {duration}ms steps(1, end) {loop}; }}')
    styles.append(f'@keyframes yue-face-{name} {{')
    previous = None
    for frame, (*_, pose) in enumerate(samples):
        if pose != previous or frame == frames:
            styles.append(f'  {frame * 100 / frames:.5f}% {{ transform: {expression_offset(pose)}; }}')
        previous = pose
    styles.append('}')

metadata.append("  still: { label: '静态', duration: 0 },")
(package / 'motion.css').write_text('\n'.join(styles) + '\n', encoding='utf-8')
(package / 'motion.ts').write_text('\n'.join([
    '// Generated from the approved Xiaoyue motion artwork and timing.',
    "export const motionBody = '/pages/assistant-motion/static/body.png'", '',
    'export const eyeGlints = [', *glints, '] as const', '',
    'export const motionActions = {', *metadata, '} as const',
    '', 'export type MotionAction = keyof typeof motionActions', '',
]), encoding='utf-8')
