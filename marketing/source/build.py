"""Сборка из /work: /opt/venv/bin/python source/build.py"""
import base64
import os
import shutil
import sys
from pathlib import Path

SRC = Path(__file__).resolve().parent
ROOT = SRC.parent
BRAND = ROOT / 'brand'
SITE = ROOT / 'site'
ASSETS = ROOT / 'assets'


def read(path):
    return path.read_text(encoding='utf8')


def put(path, text):
    path.write_text(text, encoding='utf8')


def landing():
    (SITE/'fonts').mkdir(exist_ok=True, parents=True)
    files = [BRAND/name for name in ['edge.svg', 'grain.png', 'plane.svg', 'bishkek.svg']]
    files += [SRC/name for name in ['run.svg', 'portrait.svg','rush.svg', 'bell.svg', 'laptop.svg', 'underline.svg']]
    files += list((BRAND/'fonts').glob('*.woff2'))
    css = read(BRAND/'base.css') + read(SRC/'page.css')
    html = read(SRC/'index.html')
    put(SITE/'style.css', css)
    put(SITE/'index.html', html)
    shutil.copy(SRC/'editor.js', SITE)
    for file in files:
        name = file.name if file.suffix != '.woff2' else 'fonts/' + file.name
        shutil.copy(file, SITE/name)
        mime = {'.svg':'image/svg+xml', '.png':'image/png', '.woff2':'font/woff2'}[file.suffix]
        uri = 'data:' + mime + ';base64,' + base64.b64encode(file.read_bytes()).decode()
        css = css.replace(f'url({name})', f'url({uri})')
        html = html.replace(f'="{name}"', f'="{uri}"')
    licenses = []
    for path in sorted((BRAND/'fonts').glob('*.txt')):
        shutil.copy(path, SITE/'fonts')
        licenses.append(read(path))
    html = html.replace('<link rel="stylesheet" href="style.css">', '<style>\n' + css + '</style>')
    html = html.replace('<script src="editor.js"></script>', '<script>\n' + read(SRC/'editor.js') + '</script>')
    html = html.replace('</head>', '<script type="text/plain" id="font-licenses">\n' + '\n'.join(licenses) + '</script>\n</head>')
    put(ROOT/'portable.html', html)


def campaign():
    os.environ['PLAYWRIGHT_NODEJS_PATH'] = shutil.which('node')
    from playwright.sync_api import sync_playwright
    from PIL import Image, ImageChops
    ASSETS.mkdir(exist_ok=True)
    shutil.copy(SRC/'posts.txt', ASSETS)
    text = read(SRC/'print.html')
    blocks = {
        'logo': '<div class="logo"><img src="portrait.svg">Тапалак</div>',
        'handle': '<div class="handle"><img src="../brand/plane.svg">@tapalakin_bot</div>',
        'city': '<img class="city" src="../brand/bishkek.svg">',
        'race': '<div class="race"><img src="run.svg"></div>',
        'qr': '<div class="qr"><img src="../brand/telegram.png"></div>',
        'tabs':'<span>@tapalakin_bot</span>' * 16,
        'rays': '<svg class="rays" viewBox="0 0 100 100" stroke="#191820" stroke-linecap="round" stroke-width="10"><path d="M15 68L6 26M43 71L59 11M67 80L94 59"/></svg>',
    }
    for tag, block in blocks.items():
        text = text.replace(f'<{tag}/>', block)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path='/usr/bin/chromium', args=['--no-sandbox'])
        page = browser.new_page(viewport={'width':1654, 'height':2339})
        page.goto(SRC.as_uri() + '/')
        page.set_content(text)
        page.evaluate('document.fonts.ready')
        assert page.evaluate('Array.from(document.images).every(i=> i.naturalWidth>0)')
        for frame in page.locator('main').all():
            key = frame.get_attribute('id')
            path = ASSETS / (('A4' if key=='a4' else key) + '.png')
            frame.screenshot(path=path)
            if key in ['card','a4']:
                qr = Image.open(BRAND/'telegram.png').convert('RGBA').convert('RGB')
                x,y = frame.locator('.qr img').evaluate('i=>[i.x, i.y+scrollY-i.closest("main").offsetTop]')
                piece = Image.open(path).convert('RGB').crop((x,y,x+396,y+396))
                assert not ImageChops.difference(piece,qr).getbbox()
        browser.close()


if __name__ == '__main__':
    landing()
    if '--site' not in sys.argv:
        campaign()
