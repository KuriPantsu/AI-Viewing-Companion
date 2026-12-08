"""Build the pixel whale's Live2D package. See README.md for the writer version."""

import json
import math
from pathlib import Path

import numpy as np
from PIL import Image
from autorig.build import ArtMeshSpec, RigBuilder
from autorig.emit import cdi3, eye_blink_group, lipsync_group, model3
from autorig.mesh import Mesh

HERE = Path(__file__).resolve().parent
OUTPUT = HERE.parents[1] / "frontend/public/models/feizhaiyu"
SOURCE = HERE / "pixel-front.png"
NAME = "Feizhaiyu"
ATLAS_SIZE = 512
PPU = 83.5
# Leave enough room above the ahoge throughout tilt and inhalation.
CANVAS_SCALE = .94

# Inclusive spans through eyelashes and irises, from row 70 through 83.
# The fringe outside these spans belongs to the underlying head.
EYE_ROWS = {
    "R": [(54, 62), (52, 63), (50, 64), (47, 64), (47, 64), (49, 64),
          (49, 64), (50, 64), (50, 64), (53, 64), (53, 64), (54, 64),
          (54, 64), (55, 63)],
    "L": [(85, 92), (84, 94), (83, 96), (82, 99), (82, 98), (82, 97),
          (82, 97), (82, 96), (82, 96), (82, 93), (82, 93), (82, 92),
          (82, 92), (83, 91)],
}
NAMES = ("idle", "thinking", "happy", "surprised", "doubtful", "sad")
TILTS = (0, -5, 4, -2, 6, -4)
PAINT = ["ParamPaint" + name.title() for name in NAMES[1:]]
PARAMS = {
    "ParamAngleZ": ([-8, -5, -4, -2, 0, 4, 6, 8], 0),
    "ParamBreath": ([0, 1], 0),
    "ParamEyeLOpen": ([0, .22, 1], 1),
    "ParamEyeROpen": ([0, .22, 1], 1),
    "ParamBrowLY": ([-1, 0, 1], 0),
    "ParamBrowRY": ([-1, 0, 1], 0),
    "ParamMouthOpenY": ([0, .32, 1], 0),
    "ParamMouthForm": ([-1, 0, 1], 0),
    "ParamNeutralInk": ([0, .10, 1], 1),
    **{key: ([0, 1], 0) for key in PAINT},
}

# Crop rectangles on each 128px art cell, then corresponding registration
# points on the sheet and on the 147px body. Each art pixel is half a body pixel.
FEATURES = {
    "BrowR": ((24, 28, 60, 50), (40, 42), (59, 68)),
    "BrowL": ((68, 28, 113, 50), (88, 42), (88, 68)),
    "EyeR": ((10, 49, 62, 88), (37, 69), (56.5, 77)),
    "EyeL": ((69, 49, 118, 88), (91, 69), (90.5, 77)),
    "Mouth": ((54, 90, 75, 104), (64, 96), (73.5, 87.5)),
}


def shade_chin(portrait):
    # Trace the skin side of the jaw. Each row contains two mirrored ramps;
    # the locks in front of the cheeks and the collar below keep their ink.
    colors = {"e": "#a57472", "m": "#c99285", "s": "#e3b2a1", "l": "#f2ccbd"}
    ramps = [
        (88, 53, "ms", 93),
        (89, 53, "emsl", 93),
        (90, 55, "emmssl", 91),
        (91, 58, "emmssllll", 88),
        (92, 61, "eemmmssssllll", 85),
    ]
    for y, left, ramp, right in ramps:
        for offset, shade in enumerate(ramp):
            color = tuple(bytes.fromhex(colors[shade][1:])) + (255,)
            portrait.putpixel((left + offset, y), color)
            portrait.putpixel((right - offset, y), color)


def clear_face(source):
    body = source.copy()
    skin = source.getpixel((73, 85))
    for rows in EYE_ROWS.values():
        for y, (start, end) in enumerate(rows, 70):
            for x in range(start, end + 1):
                fill = source.getpixel((x, 75 if y == 73 else 71)) if x < 49 or x > 98 else skin
                body.putpixel((x, y), fill)
    for start, end in ((58, 63), (85, 88)):
        for x in range(start, end + 1):
            body.putpixel((x, 68), skin)
    for x in (72, 73, 74):
        body.putpixel((x, 87), skin)
    return body


def grid_indices(cols, rows):
    indices = []
    for row in range(rows - 1):
        for col in range(cols - 1):
            a = row * cols + col
            indices.extend((a, a + 1, a + cols, a + 1, a + cols + 1, a + cols))
    return np.array(indices, dtype=np.uint16)


def feature_grid(cell, feature):
    box, anchor, target = FEATURES[feature]
    tile = cell.crop(box)
    left, top, right, bottom = tile.getbbox()
    pixels = np.asarray(tile)
    if feature.startswith("Eye"):
        # The iris is an interior landmark. Matching its center prevents a
        # second pupil appearing when a sideways glance blends into neutral.
        r, g, b, a = pixels.astype(int).transpose(2, 0, 1)
        iy, ix = np.where((b > r + 35) & (b > 95) & (a > 128))
        xs = [left, ix.mean() + .5, right]
        ys = [top, iy.mean() + .5, bottom]
        coords = np.array([(x, y) for y in ys for x in xs])
        idx = grid_indices(3, 3)
    else:
        # Match upper and lower ink contours in five vertical sections. At an
        # endpoint the UVs map exactly back onto the pixels of that drawing.
        mask = pixels[:, :, 3] > 0
        xs = np.linspace(left, right, 5)
        columns = np.flatnonzero(mask.any(axis=0))
        top_edge, bottom_edge = [], []
        for col in columns:
            ink = np.flatnonzero(mask[:, col])
            top_edge.append(ink[0])
            bottom_edge.append(ink[-1] + 1)
        upper = np.interp(xs, columns + .5, top_edge) - 1
        lower = np.interp(xs, columns + .5, bottom_edge) + 1
        # Include every painted pixel between the measured landmarks.
        for i in range(4):
            band = (columns + .5 >= xs[i]) & (columns + .5 < xs[i + 1])
            if not band.any():
                continue
            upper[i:i + 2] = np.minimum(upper[i:i + 2], np.min(np.array(top_edge)[band]) - .5)
            lower[i:i + 2] = np.maximum(lower[i:i + 2], np.max(np.array(bottom_edge)[band]) + .5)
        coords = np.array([(x, y) for edge in (upper, lower) for x, y in zip(xs, edge)])
        idx = grid_indices(5, 2)
    positions = (coords + box[:2] - np.asarray(anchor)) / 2 + target
    return tile, coords, positions, idx


def model_points(points, size, angle=0):
    x, y = points.T
    theta = np.radians(angle) * np.clip((155 - y) / 60, 0, 1)
    dx, dy = x - 73.5, y - 95
    tilted = np.column_stack((73.5 + np.cos(theta) * dx - np.sin(theta) * dy,
                              95 + np.sin(theta) * dx + np.cos(theta) * dy))
    return (tilted - size / 2) * CANVAS_SCALE / PPU


def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def share_registered_positions(moc):
    # Different paintings have different UVs but use identical landmark grids.
    # Keep one aligned position block for every distinct Cubism keyform.
    offsets = moc["art_mesh_key_src.key_pos_off"]
    positions = np.asarray(moc["key_pos_src.xy"], dtype=np.float32)
    unique, compact, new_offsets = {}, [], []
    for start, end in zip(offsets, offsets[1:] + [len(positions)]):
        block = positions[start:end]
        key = block.tobytes()
        if key not in unique:
            unique[key] = len(compact)
            compact.extend(block.tolist())
        new_offsets.append(unique[key])
    moc["art_mesh_key_src.key_pos_off"] = new_offsets
    moc["key_pos_src.xy"] = compact
    moc.set_count("keyform_pos", len(compact))


def build():
    source = Image.open(SOURCE).convert("RGBA")
    shade_chin(source)
    body = clear_face(source)
    size = np.array(source.size)
    sheet = Image.open(HERE / "expressions.png").convert("RGBA")
    cells = [sheet.crop((i % 3 * 128, i // 3 * 128, (i % 3 + 1) * 128, (i // 3 + 1) * 128))
             for i in range(len(NAMES))]
    features = {key: [feature_grid(cell, key) for cell in cells] for key in FEATURES}
    OUTPUT.mkdir(parents=True, exist_ok=True)
    rig = RigBuilder(*source.size)
    rig.canvas.pixels_per_unit = PPU
    rig.canvas.canvas_flag = 0
    indexes = {key: rig.add_param(key, vals[0], vals[-1], default, vals)
               for key, (vals, default) in PARAMS.items()}
    atlas = Image.new("RGBA", (ATLAS_SIZE, ATLAS_SIZE))
    opacity_keys = []
    draw_orders = {"Body": 0, "BrowR": 10, "BrowL": 20, "Fringe": 30,
                   "EyeR": 40, "EyeL": 50, "Mouth": 60}

    def add(name, group, rest, uv, indices, keys, shape, opacity, order):
        def deform(cell):
            values = {k: PARAMS[k][0][j] for k, j in zip(keys, cell)}
            return model_points(shape(values), size, values["ParamAngleZ"])

        mesh = Mesh(model_points(rest, size), uv / ATLAS_SIZE, indices)
        rig.add_mesh(ArtMeshSpec("Art" + name, mesh, rig.add_part("Part" + name),
                                 draw_order=draw_orders[group] + order,
                                 bound_params=[indexes[k] for k in keys], deform=deform))
        opacity_keys.append((keys, opacity))

    atlas.paste(body, (0, 0))
    xs = np.linspace(0, size[0], math.ceil(size[0] / 9) + 1)
    ys = np.linspace(0, size[1], math.ceil(size[1] / 9) + 1)
    body_points = np.array([(x, y) for y in ys for x in xs])
    x, y = body_points.T
    chest = np.maximum(0, 1 - ((x - 73.5) / 33) ** 2) ** 2
    chest *= np.maximum(0, 1 - ((y - 117) / 22) ** 2) ** 2
    delta = np.column_stack(((x - 73.5) * .027 * chest, -.95 * chest))
    add("Body", "Body", body_points, body_points, grid_indices(len(xs), len(ys)),
        ["ParamAngleZ", "ParamBreath"], lambda v: body_points + v["ParamBreath"] * delta, lambda v: 1, 0)

    # Forehead locks sit above the brows. Use the exact same hair pixels as the body.
    fringe_box = (48, 60, 100, 72)
    fringe = body.crop(fringe_box)
    fr = np.array(fringe)
    fr[fr[:, :, 2].astype(int) <= fr[:, :, 0].astype(int) + 10] = 0
    fr[:, 19:32] = 0  # center of the fringe never crosses either brow
    fringe = Image.fromarray(fr)
    fringe_origin = (151, 3)
    atlas.paste(fringe, fringe_origin)
    rect = np.array([(0, 0), (fringe.width, 0), (0, fringe.height), fringe.size])
    fringe_points = rect + fringe_box[:2]
    add("Fringe", "Fringe", fringe_points, rect + fringe_origin, grid_indices(2, 2),
        ["ParamAngleZ"], lambda v: fringe_points, lambda v: 1, 0)

    sheet_origin = np.array((2, 176))
    atlas.paste(sheet, tuple(sheet_origin))

    portrait = body.resize(tuple(size * 2), Image.Resampling.NEAREST)
    for feature, drawings in features.items():
        box, anchor, target = FEATURES[feature]
        location = np.rint(np.array(target) * 2 + box[:2] - np.array(anchor)).astype(int)
        if feature == "EyeR":
            portrait.alpha_composite(fringe.resize((fringe.width * 2, fringe.height * 2), Image.Resampling.NEAREST),
                                     (fringe_box[0] * 2, fringe_box[1] * 2))
        portrait.alpha_composite(drawings[0][0], tuple(location))
        is_eye = feature.startswith("Eye")
        is_mouth = feature == "Mouth"
        control = ("Param" + feature + "Open" if is_eye else
                   "ParamMouthOpenY" if is_mouth else "Param" + feature + "Y")
        keys = ["ParamAngleZ", *PAINT, control]
        shapes = [d[2] for d in drawings]
        open_mouth = (shapes[3] - [73.5, 87.6]) * [1.55, 1.25] + [73.5, 87.6] if is_mouth else None

        def face_shape(v, shapes=shapes, control=control, is_eye=is_eye, is_mouth=is_mouth, open_mouth=open_mouth):
            # At a grid corner the uppermost selected drawing owns the shape.
            # Cubism interpolates the corresponding vertices between corners.
            selected = max((i for i, key in enumerate(PAINT, 1) if v[key]), default=0)
            p = shapes[selected].copy()
            amount = v[control]
            if is_eye:
                p[:, 1] = 78.4 + (p[:, 1] - 78.4) * (.09 + .91 * amount)
            elif is_mouth:
                p += amount * (open_mouth - p)
            else:
                p[:, 1] -= amount * 1.7
            return p

        for i, (tile, coords, rest, indices) in enumerate(drawings):
            origin = sheet_origin + [i % 3 * 128, i // 3 * 128] + np.array(box[:2])
            def opacity(v, i=i, is_eye=is_eye, is_mouth=is_mouth, control=control):
                # Keep ink underneath a dissolving neutral pose. Fading both
                # sides equally would let the skin show through both pupils.
                weight = v[PAINT[i - 1]] if i else min(1, v["ParamNeutralInk"] / .10)
                if is_eye and v[control] == 0:
                    return 0
                if is_mouth:
                    weight *= max(0, 1 - v[control] / .32)
                return weight
            add(feature + NAMES[i].title(), feature, rest, coords + origin, indices,
                keys if i else keys + ["ParamNeutralInk"], face_shape, opacity, i)
            if is_mouth and i == 3:
                voice_uv = coords + origin

        if is_eye:
            # Retain the painted upper lash for the last part of the blink.
            ink = np.array(drawings[0][0])
            for col in range(ink.shape[1]):
                rows = np.flatnonzero(ink[:, col, 3])
                if len(rows):
                    ink[rows[0] + 4:, col] = 0
            lash = Image.fromarray(ink)
            lash_origin = np.array((151 if feature == "EyeR" else 210, 25))
            atlas.paste(lash, tuple(lash_origin))
            rect = np.array([(0, 0), (lash.width, 0), (0, lash.height), lash.size])
            pos = (rect + box[:2] - np.array(anchor)) / 2 + target
            pos[:, 1] = 78 + (pos[:, 1] - 72) * .55
            add(feature + "Lid", feature, pos, rect + lash_origin, grid_indices(2, 2),
                ["ParamAngleZ", control], lambda v, pos=pos: pos,
                lambda v, key=control: float(v[key] == 0), 6)
        elif is_mouth:
            # Speech opens onto the actual painted surprised mouth. Its outline
            # shares the resting mouth's landmarks until the voice opens it.
            def voice_shape(v, face_shape=face_shape):
                p = face_shape(v)
                p[:, 0] += (p[:, 0] - 73.5) * .12 * v["ParamMouthForm"] * v["ParamMouthOpenY"]
                return p
            add("MouthVoice", feature, shapes[3], voice_uv, drawings[3][3], keys + ["ParamMouthForm"],
                voice_shape, lambda v: min(1, v["ParamMouthOpenY"] / .32), 6)

    portrait.save(HERE / "portrait.png")
    atlas.resize((ATLAS_SIZE * 4, ATLAS_SIZE * 4), Image.Resampling.NEAREST).save(OUTPUT / "texture.png")
    moc = rig.build()
    moc["art_mesh_src.mask_off"] = [0] * len(rig.meshes)
    for start, count, (keys, opacity) in zip(moc["art_mesh_src.keyform_off"], moc["art_mesh_src.key_len"], opacity_keys):
        for j in range(count):
            k = j
            values = {}
            for key in keys:
                levels = PARAMS[key][0]
                values[key] = levels[k % len(levels)]
                k //= len(levels)
            moc["art_mesh_key_src.opacity"][start + j] = opacity(values)
    share_registered_positions(moc)
    moc.to_file(OUTPUT / (NAME + ".moc3"))
    manifest = model3(NAME, ["texture.png"], False, True, [eye_blink_group(indexes), lipsync_group(indexes)])
    expressions = []
    (OUTPUT / "expressions").mkdir(exist_ok=True)
    for i, name in enumerate(NAMES):
        file = f"expressions/{name}.exp3.json"
        expressions.append({"Name": name, "File": file})
        values = {"ParamAngleZ": TILTS[i], "ParamNeutralInk": int(i == 0),
                  **{k: int(j == i) for j, k in enumerate(PAINT, 1)}}
        write_json(OUTPUT / file, {"Type": "Live2D Expression", "FadeInTime": .24, "FadeOutTime": .24,
                   "Parameters": [{"Id": k, "Value": v, "Blend": "Overwrite"} for k, v in values.items()]})
    manifest["FileReferences"]["Expressions"] = expressions
    write_json(OUTPUT / (NAME + ".model3.json"), manifest)
    write_json(OUTPUT / (NAME + ".cdi3.json"), cdi3(rig.params, rig.parts))


if __name__ == "__main__":
    build()
