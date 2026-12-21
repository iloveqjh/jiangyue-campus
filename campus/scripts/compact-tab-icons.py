from io import BytesIO
from pathlib import Path

from PIL import Image


def compact_png(path: Path) -> int:
    with Image.open(path) as image:
        size = image.size
        original = image.convert('RGBA').tobytes()

    values = iter(original)
    pixels = list(zip(values, values, values, values))
    colors = sorted(set(pixels))
    if len(colors) > 256:
        return 0

    indexes = {color: index for index, color in enumerate(colors)}
    compact = Image.frombytes('P', size, bytes(indexes[pixel] for pixel in pixels))
    compact.putpalette([channel for color in colors for channel in color[:3]])
    output = BytesIO()
    compact.save(output, format='PNG', transparency=bytes(color[3] for color in colors), optimize=True)

    output.seek(0)
    with Image.open(output) as check:
        if check.size != size or check.convert('RGBA').tobytes() != original:
            raise ValueError(f'PNG optimization changed pixels in {path.name}')

    encoded = output.getvalue()
    saved = path.stat().st_size - len(encoded)
    if saved > 0:
        path.write_bytes(encoded)
    return max(saved, 0)


if __name__ == '__main__':
    directory = Path(__file__).resolve().parents[1] / 'src' / 'static' / 'tabbar'
    savings = sum(compact_png(icon) for icon in sorted(directory.glob('*.png')))
    print(f'Saved {savings:,} bytes without changing icon pixels.')
