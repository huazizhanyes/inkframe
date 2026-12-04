"""Export arm-rotation checks from a native layered SVG."""

import argparse
import json
from pathlib import Path
import xml.etree.ElementTree as ET

SVG = "http://www.w3.org/2000/svg"
ET.register_namespace("", SVG)
ET.register_namespace("inkscape", "http://www.inkscape.org/namespaces/inkscape")
ET.register_namespace("xlink", "http://www.w3.org/1999/xlink")


def rotate(angle, pivot):
    x, y = pivot
    return f"rotate({angle:g} {x:g} {y:g})"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("svg", type=Path)
    parser.add_argument("joints", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("--side", choices=("screen-left", "screen-right"), default="screen-right")
    args = parser.parse_args()

    source = args.svg.read_bytes()
    joints = json.loads(args.joints.read_text(encoding="utf-8"))["joints"][args.side]
    right = args.side == "screen-right"
    angles = (-92, -53, 8) if right else (81, 63, -16)
    orders = {"upper-arm": 1, "forearm": 2, "cuff": 2, "hand": 3}
    args.out.mkdir(parents=True, exist_ok=True)
    for label, amount in (("half-raised", 0.5), ("raised", 1), ("arm-hidden", 0)):
        root = ET.fromstring(source)
        groups = {group.get("id"): group for group in root.findall(f"{{{SVG}}}g")}
        transforms = [
            rotate(angle * amount, joints[joint])
            for angle, joint in zip(angles, ("shoulder", "elbow", "wrist"))
        ]
        for part, order in orders.items():
            group = groups.get(f"{part}-{args.side}")
            if group is None:
                if part == "cuff":
                    continue
                parser.error(f"Missing top-level layer: {part}-{args.side}")
            if amount == 0:
                root.remove(group)
                continue
            part_transforms = transforms[:order]
            if group.get("transform"):
                part_transforms.append(group.get("transform"))
            group.set("transform", " ".join(part_transforms))
        if amount:
            x, y, width, height = map(float, root.get("viewBox").replace(",", " ").split())
            extra = width * 0.65
            if not right:
                x -= extra
            root.set("viewBox", f"{x:g} {y:g} {width + extra:g} {height:g}")
            root.set("width", f"{width + extra:g}")
            root.set("height", f"{height:g}")
        ET.ElementTree(root).write(args.out / f"{label}.svg", encoding="utf-8")


if __name__ == "__main__":
    main()
