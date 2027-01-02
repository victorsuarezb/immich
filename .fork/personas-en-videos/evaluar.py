#!/usr/bin/env python3
"""Mide con las caras ya aprobadas si conviene fiarse de quien ya está en el vídeo. Solo lee, sin conectarse a nada."""

import sys
from collections import Counter
from pathlib import Path

import personas_videos as pv


def main():
    folder = Path(sys.argv[1])
    photos = {}
    for path in folder.glob("caras-conocidas-*.json"):
        for faces in pv.read_json(path, {}).values():
            for face in faces:
                if face["person"]:
                    photos.setdefault(face["person"], []).append(pv.unit(face["embedding"]))
    saved = [{**entry, "center": pv.unit(entry["center"])} for entry in pv.read_json(folder / "guardadas.json", [])]
    first = [pv.match(entry["center"], photos) for entry in saved]
    votes = {}
    for entry, found in zip(saved, first):
        votes.setdefault(entry["person"], Counter())[found["person"]] += 1 / found["distance"] ** 4
    ids = {name: counter.most_common(1)[0][0] for name, counter in votes.items()}
    print("caras aprobadas", len(saved), "| nombres", len(ids), "| personas distintas", len(set(ids.values())))

    rows = {near: Counter() for near in (0.03, 0.05, 0.1, 0.15)}
    total = Counter()
    for entry in saved:
        known = {person: list(vectors) for person, vectors in photos.items()}
        for other in saved:
            if other["video"] != entry["video"]:
                known[ids[other["person"]]].append(other["center"])
        found = pv.match(entry["center"], known)
        who = ids[entry["person"]]
        others = [ids[o["person"]] for o in saved if o["video"] == entry["video"] and o["key"] != entry["key"]]
        right = "bien" if found["person"] == who else "MAL"
        total[right] += 1
        if found["person"] in others or not others:
            continue
        for near, row in rows.items():
            if pv.may_be_present(found, others, near):
                row[f"{right}, {'ya estaba' if who in others else 'era otra persona'}"] += 1
    print("primera propuesta:", dict(total))
    for near, row in rows.items():
        print(f"se plegarían con {near}:", dict(row))


if __name__ == "__main__":
    main()
