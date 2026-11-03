#!/usr/bin/env python3
from pathlib import Path
import hashlib
import json
import shutil
import sys
from PIL import Image

root = Path(__file__).resolve().parents[1]
source = Path(sys.argv[1]).resolve()
public = root / 'public'
brand = public / 'images/brand'
brand.mkdir(parents=True, exist_ok=True)

def copy(origin, target):
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(origin, target)

for name in ('app_icon_source', 'app_icon_foreground', 'app_icon_inverted'):
    for ext in ('svg', 'png'):
        copy(source / f'assets/icons/{name}.{ext}', brand / f'{name}.{ext}')
copy(source / 'assets/images/axichat_banner.png', brand / 'axichat_banner.png')
for name in ('Icon-192.png', 'Icon-512.png', 'Icon-maskable-192.png', 'Icon-maskable-512.png'):
    copy(source / 'web/icons' / name, public / 'icons' / name)
for size in (16, 32):
    copy(source / f'assets/icons/favicon-{size}.png', public / f'favicon-{size}x{size}.png')
    copy(public / f'favicon-{size}x{size}.png', public / f'favicon-tab-{size}.png')
    for theme in ('light', 'dark'):
        copy(public / f'favicon-{size}x{size}.png', public / f'favicon-{theme}-{size}.png')

foreground = Image.open(brand / 'app_icon_foreground.png').convert('RGBA')
black = Image.new('RGBA', foreground.size, (0, 0, 0, 0))
black.putalpha(foreground.getchannel('A'))
black.save(brand / 'axichat_logo_black.png')
foreground.save(brand / 'axichat_logo_white.png')
copy(brand / 'app_icon_source.png', brand / 'axichat_icon.png')
for name in ('axichat_icon', 'axichat_banner'):
    Image.open(brand / f'{name}.png').save(brand / f'{name}.webp', 'WEBP', lossless=True)

catalog = source / 'ios/Runner/Assets.xcassets/AppIcon.appiconset'
for size, name in {
    57: '57x57@1x', 60: '20x20@3x', 72: '72x72@1x', 76: '76x76@1x',
    114: '57x57@2x', 120: '60x60@2x', 144: '72x72@2x',
    152: '76x76@2x', 180: '60x60@3x',
}.items():
    copy(catalog / f'Icon-App-{name}.png', public / f'apple-icon-{size}x{size}.png')
copy(public / 'icons/Icon-192.png', public / 'android-icon-192x192.png')
large = Image.open(brand / 'app_icon_source.png')
for size, filename in ((96, 'favicon-96x96.png'), (144, 'ms-icon-144x144.png')):
    large.resize((size, size), Image.Resampling.LANCZOS).save(public / filename)
icons = [Image.open(public / f'favicon-{s}x{s}.png').convert('RGBA') for s in (16, 32)]
icons[-1].save(public / 'favicon.ico', sizes=[(16, 16), (32, 32)], append_images=[icons[0]])
copy(public / 'favicon.ico', public / 'favicon-tab.ico')
manifest = json.loads((public / 'manifest.json').read_text())
manifest['icons'] = [
    {'src': f'icons/Icon-{kind}{size}.png?v=' + hashlib.sha256((public / f'icons/Icon-{kind}{size}.png').read_bytes()).hexdigest()[:12], 'sizes': f'{size}x{size}',
     'type': 'image/png', 'purpose': 'maskable' if kind else 'any'}
    for kind in ('', 'maskable-') for size in (192, 512)
]
(public / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
inputs = [f'assets/icons/{name}.{ext}'
          for name in ('app_icon_source', 'app_icon_foreground', 'app_icon_inverted')
          for ext in ('svg', 'png')]
inputs += ['assets/icons/favicon-16.png',
          'assets/icons/favicon-32.png', 'assets/images/axichat_banner.png']
inputs += [f'web/icons/{name}' for name in ('Icon-192.png','Icon-512.png','Icon-maskable-192.png','Icon-maskable-512.png')]
outputs = []
for pattern in ('images/brand/app_icon_*', 'images/brand/axichat_*', 'icons/Icon-*.png',
                'favicon*', 'apple-icon-*.png', 'android-icon-*.png', 'ms-icon-*.png', 'manifest.json'):
    outputs.extend(public.glob(pattern))
exports = {}
for path in sorted(set(outputs)):
    record = {'sha256': hashlib.sha256(path.read_bytes()).hexdigest()}
    if path.suffix == '.png':
        with Image.open(path) as image:
            record.update(width=image.width, height=image.height)
    exports[path.relative_to(public).as_posix()] = record
(brand / 'provenance.json').write_text(json.dumps({
    'source': 'Axichat current working tree; assets/icons/README.md',
    'sha256': {name: hashlib.sha256((source / name).read_bytes()).hexdigest() for name in inputs},
    'exports': exports,
}, indent=2) + '\n')
print('Updated canonical branding, compatibility copies, favicons, touch icons, and manifest icons.')
