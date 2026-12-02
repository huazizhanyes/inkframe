#!/usr/bin/env python3
"""Validate, split, and preview hand-authored layered SVG files.

This helper does not trace images or infer drawing geometry.
"""
from __future__ import annotations

import argparse
import base64
import copy
import json
import math
import mimetypes
import re
import sys
from pathlib import Path
from xml.etree import ElementTree as ET

SVG_NS = 'http://www.w3.org/2000/svg'
INK_NS = 'http://www.inkscape.org/namespaces/inkscape'
ET.register_namespace('', SVG_NS)
ET.register_namespace('inkscape', INK_NS)
ET.register_namespace('xlink', 'http://www.w3.org/1999/xlink')
SVG = '{' + SVG_NS + '}'
INK = '{' + INK_NS + '}'


def load_svg(path: Path):
    tree = ET.parse(path)
    root = tree.getroot()
    if root.tag != SVG + 'svg':
        raise ValueError('Root element must be <svg> in the SVG namespace.')
    view_box = root.get('viewBox')
    if not view_box:
        raise ValueError('Root <svg> must have a viewBox.')
    try:
        coords = [float(v) for v in re.split(r'[\s,]+', view_box.strip())]
    except ValueError as exc:
        raise ValueError(f'Invalid viewBox: {view_box!r}') from exc
    if len(coords) != 4 or not all(math.isfinite(v) for v in coords) or coords[2] <= 0 or coords[3] <= 0:
        raise ValueError(f'Invalid viewBox: {view_box!r}')
    return tree, root, coords


def semantic_layers(root):
    return [child for child in list(root) if child.tag == SVG + 'g' and child.get('id')]


def inspect(path: Path):
    tree, root, coords = load_svg(path)
    ids = [node.get('id') for node in root.iter() if node.get('id')]
    duplicates = sorted({ident for ident in ids if ids.count(ident) > 1})
    layers = semantic_layers(root)
    raster_nodes = sum(1 for node in root.iter() if node.tag == SVG + 'image')
    external_refs = []
    refs = []
    event_handlers = []
    for node in root.iter():
        for key, value in node.attrib.items():
            local = key.rsplit('}', 1)[-1]
            if local == 'href' and value and not value.startswith(('data:', '#')):
                external_refs.append(value)
            if local == 'href' and value.startswith('#'):
                refs.append(value[1:])
            for url in re.findall(r'url\(\s*[\"\']?([^\s)\"\']+)', value):
                if url.startswith('#'):
                    refs.append(url[1:])
                else:
                    external_refs.append(url)
            if local.lower().startswith('on'):
                event_handlers.append(local)
    scripts = [node for node in root.iter() if node.tag in (SVG + 'script', SVG + 'foreignObject')]
    path_count = sum(1 for node in root.iter() if node.tag == SVG + 'path')
    warnings = []
    if not layers:
        warnings.append('No direct child <g id="..."> groups found; export requires semantic top-level groups.')
    if any(not node.get(INK + 'groupmode') == 'layer' for node in layers):
        warnings.append('One or more top-level groups lack Inkscape layer metadata; groups are still editable SVG groups.')
    if any(node.tag == SVG + 'style' for node in root.iter()):
        warnings.append('Embedded stylesheets may depend on selectors or inheritance when parts are exported.')
    if external_refs:
        warnings.append('External resources may not travel with the SVG: ' + ', '.join(sorted(set(external_refs))))
    result = {
        'file': path.name,
        'viewBox': root.get('viewBox'),
        'canvas_units': {'width': coords[2], 'height': coords[3]},
        'top_level_groups': len(layers),
        'layers': [{'id': n.get('id'), 'label': n.get(INK + 'label', n.get('id'))} for n in layers],
        'paths': path_count,
        'embedded_image_elements': raster_nodes,
        'external_references': sorted(set(external_refs)),
        'active_content': len(scripts),
        'duplicate_ids': duplicates,
        'warnings': warnings,
    }
    errors = []
    if duplicates:
        errors.append('Duplicate IDs: ' + ', '.join(duplicates))
    if raster_nodes:
        errors.append(f'Contains {raster_nodes} embedded image element(s); expected editable vector geometry.')
    if scripts:
        errors.append(f'Contains {len(scripts)} script/foreignObject element(s); active content is unsupported.')
    if event_handlers:
        errors.append('SVG event handlers are unsupported.')
    missing = sorted(set(refs) - set(ids))
    if missing:
        errors.append('Missing internal references: ' + ', '.join(missing))
    if external_refs:
        errors.append('Use self-contained SVG geometry; external resources are unsupported.')
    result['missing_internal_references'] = missing
    result['errors'] = errors
    return tree, root, coords, result


def save_svg(root, out: Path, coords):
    root = copy.deepcopy(root)
    root.set('viewBox', ' '.join(format(v, '.12g') for v in coords))
    ET.ElementTree(root).write(out, encoding='utf-8', xml_declaration=True)


def reference_data(path: Path | None):
    if path is None:
        return None
    mime = mimetypes.guess_type(path.name)[0] or 'application/octet-stream'
    if mime not in {'image/png', 'image/jpeg', 'image/webp', 'image/gif'}:
        raise ValueError('Reference must be PNG, JPEG, WebP, or GIF.')
    return 'data:' + mime + ';base64,' + base64.b64encode(path.read_bytes()).decode('ascii')


def export_svg(source: Path, out: Path, background: str | None, reference: Path | None):
    _, root, coords, result = inspect(source)
    if result['errors']:
        raise ValueError('; '.join(result['errors']))
    layers = semantic_layers(root)
    if not layers:
        raise ValueError('Cannot export parts without top-level <g id="..."> groups.')
    layer_ids = [node.get('id') for node in layers]
    if len(layer_ids) != len(set(layer_ids)):
        raise ValueError('Top-level groups must have unique IDs.')
    if background and background not in layer_ids:
        raise ValueError(f'Background group {background!r} is not a top-level group ID.')
    for node in root:
        if node.tag not in {SVG+'g', SVG+'defs', SVG+'style', SVG+'title', SVG+'desc', SVG+'metadata'}:
            raise ValueError('Put visible geometry into top-level named groups before exporting parts.')
        if node.tag == SVG+'g' and not node.get('id'):
            raise ValueError('Every top-level group needs an ID before export.')
    ref_data = reference_data(reference)
    out.mkdir(parents=True, exist_ok=True)
    stem = 'drawing'
    full_path = out / 'drawing.svg'
    save_svg(root, full_path, coords)
    background_index = layer_ids.index(background) if background else None
    if background:
        transparent_root = copy.deepcopy(root)
        transparent_layer = next(n for n in list(transparent_root) if n.tag == SVG + 'g' and n.get('id') == background)
        transparent_root.remove(transparent_layer)
        save_svg(transparent_root, out / f'{stem}-transparent.svg', coords)
    defs = [copy.deepcopy(n) for n in list(root) if n.tag in {SVG+'defs', SVG+'style'}]
    parts_dir = out / 'parts'
    parts_dir.mkdir(exist_ok=True)
    manifest_layers = []
    for order, layer in enumerate(layers):
        ident = layer.get('id')
        label = layer.get(INK + 'label', ident)
        safe_name = re.sub(r'[^a-zA-Z0-9_-]+', '-', ident).strip('-') or 'layer'
        filename = f'{order + 1:02d}-{safe_name}.svg'
        part_root = ET.Element(SVG + 'svg', dict(root.attrib))
        for d in defs:
            part_root.append(copy.deepcopy(d))
        part_root.append(copy.deepcopy(layer))
        save_svg(part_root, parts_dir / filename, coords)
        manifest_layers.append({
            'order': order,
            'id': ident,
            'label': label,
            'file': 'parts/' + filename,
            'viewBox': coords,
            'background': ident == background,
        })
    manifest = {
        'source': source.name,
        'viewBox': root.get('viewBox'),
        'canvas': {'width': coords[2], 'height': coords[3]},
        'background': background,
        'reference': ref_data,
        'layers': manifest_layers,
    }
    (out / 'layers.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding='utf-8')
    template = Path(__file__).resolve().parents[1] / 'assets' / 'layer-viewer.html'
    html_text = template.read_text(encoding='utf-8')
    inline_svg = re.sub(r'^\s*<\?xml[^>]*\?>', '', full_path.read_text(encoding='utf-8'))
    json_text = json.dumps(manifest, ensure_ascii=False).replace('<', '\\u003c').replace('>', '\\u003e').replace('&', '\\u0026')
    html_text = html_text.replace('__ART__', inline_svg).replace('__DATA__', json_text)
    html_text = html_text.replace('__RATIO__', f'{coords[2]:.12g}/{coords[3]:.12g}')
    (out / 'layers-preview.html').write_text(html_text, encoding='utf-8')
    result_path = out / 'checks.json'
    result['exports'] = {
        'full_svg': full_path.name,
        'transparent_svg': f'{stem}-transparent.svg' if background else None,
        'parts': len(layers),
        'background_index_from_bottom': background_index,
        'viewer': 'layers-preview.html',
    }
    result_path.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({'result': 'PASS' if not result['errors'] else 'FAIL', 'layers': len(layers), 'parts': len(layers), 'output': str(out), 'warnings': result['warnings']}, ensure_ascii=False))


def render_svg(source: Path, output: Path, scale: float, reference: Path | None, executable: str | None):
    if not math.isfinite(scale) or scale <= 0 or scale > 8:
        raise ValueError('--scale must be > 0 and <= 8.')
    try:
        from playwright.sync_api import sync_playwright
        from PIL import Image, ImageDraw, ImageOps
    except ImportError as exc:
        raise RuntimeError('Rendering requires Pillow and Playwright. See references/tools.md.') from exc
    _, root, coords, result = inspect(source)
    if result['errors']:
        raise ValueError('; '.join(result['errors']))
    width, height = max(1, round(coords[2] * scale)), max(1, round(coords[3] * scale))
    svg_text = re.sub(r'^\s*<\?xml[^>]*\?>', '', source.read_text(encoding='utf-8'))
    errors = []
    launch_options = {'headless': True}
    if executable:
        launch_options['executable_path'] = executable
    with sync_playwright() as p:
        browser = p.chromium.launch(**launch_options)
        page = browser.new_page(viewport={'width': width, 'height': height}, device_scale_factor=1)
        page.on('pageerror', lambda exc: errors.append(str(exc)))
        page.on('console', lambda msg: errors.append(msg.text) if msg.type=='error' else None)
        page.set_content('<!doctype html><html><body style="margin:0">' + svg_text + '</body></html>')
        page.locator('svg').evaluate('(el,size)=>{el.style.width=size.w+"px";el.style.height=size.h+"px";el.style.display="block"}', {'w': width, 'h': height})
        invalid_paths = page.locator('svg path').evaluate_all('nodes=>nodes.filter(n=>{try{return !Number.isFinite(n.getTotalLength())}catch(e){return true}}).length')
        if invalid_paths:
            browser.close()
            raise ValueError(f'Browser could not parse {invalid_paths} path(s).')
        output.parent.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=str(output), full_page=True)
        browser.close()
    if errors:
        raise RuntimeError('Browser errors: ' + '; '.join(errors))
    report = {'source': source.name, 'output': output.name, 'size': [width, height], 'browser_errors': errors, 'invalid_path_count': 0}
    report_path = output.with_name(output.stem + '-render.json')
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    if reference:
        original = ImageOps.pad(Image.open(reference).convert('RGB'), (width,height), color='#f0eef2', method=Image.Resampling.LANCZOS)
        vector = Image.open(output).convert('RGBA').convert('RGB')
        target_height = max(original.height, vector.height)
        gutter = max(18, round(target_height * .025))
        canvas = Image.new('RGB', (original.width + vector.width + gutter, target_height + 48), '#f0eef2')
        draw = ImageDraw.Draw(canvas)
        draw.text((8, 8), 'Reference', fill='#39343e')
        draw.text((original.width + gutter + 8, 8), 'SVG redraw', fill='#39343e')
        canvas.paste(original, (0, 48))
        canvas.paste(vector, (original.width + gutter, 48))
        comparison = output.with_name(output.stem + '-comparison.png')
        canvas.save(comparison)
        report['comparison'] = comparison.name
        report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(report, ensure_ascii=False))


def main():
    parser = argparse.ArgumentParser(description='Check and package hand-authored layered SVG. This tool does not trace images.')
    sub = parser.add_subparsers(dest='command', required=True)
    check_parser = sub.add_parser('check', help='inspect SVG structure and print a JSON report')
    check_parser.add_argument('svg', type=Path)
    export_parser = sub.add_parser('export', help='export independent full-canvas parts and an interactive viewer')
    export_parser.add_argument('svg', type=Path)
    export_parser.add_argument('--out', type=Path, required=True)
    export_parser.add_argument('--background', help='ID of the top-level background group')
    export_parser.add_argument('--reference', type=Path, help='reference image; embedded in preview HTML only')
    render_parser = sub.add_parser('render', help='render SVG in Chromium and optionally make a side-by-side comparison')
    render_parser.add_argument('svg', type=Path)
    render_parser.add_argument('--output', type=Path, required=True)
    render_parser.add_argument('--scale', type=float, default=4)
    render_parser.add_argument('--reference', type=Path)
    render_parser.add_argument('--browser-executable')
    args = parser.parse_args()
    try:
        if args.command == 'check':
            _, _, _, result = inspect(args.svg)
            print(json.dumps(result, ensure_ascii=False, indent=2))
            return 1 if result['errors'] else 0
        if args.command == 'export':
            export_svg(args.svg, args.out, args.background, args.reference)
            return 0
        render_svg(args.svg, args.output, args.scale, args.reference, args.browser_executable)
        return 0
    except (OSError, ET.ParseError, ValueError, RuntimeError) as exc:
        print(f'ERROR: {exc}', file=sys.stderr)
        return 2


if __name__ == '__main__':
    raise SystemExit(main())
