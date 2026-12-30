#!/usr/bin/env python3
"""Mide con las caras aprobadas qué límite junta a cada persona sin mezclarla con otra. Solo lee."""

import sys
from collections import Counter
from pathlib import Path

import personas_videos as pv


def main():
    folder = Path(sys.argv[1])
    saved = pv.read_json(folder / "guardadas.json", [])
    vectors = [pv.unit(entry["center"]) for entry in saved]
    names = [entry["person"] for entry in saved]
    letters = {name: f"P{i}" for i, name in enumerate(sorted(set(names)), 1)}
    print("caras", len(saved), "| personas", len(letters), "| vídeos", len({entry["video"] for entry in saved}))
    print("persona y vídeo distintos", len({(entry["person"], entry["video"]) for entry in saved}))
    for limit in (0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75):
        groups = pv.link(vectors, limit)
        mixed, wrong = Counter(), 0
        for group in groups:
            counts = Counter(names[i] for i in group).most_common()
            wrong += sum(count for _, count in counts[1:])
            for name, count in counts[1:]:
                mixed[f"{letters[counts[0][0]]}+{letters[name]}"] += count
        single = sum(len(group) == 1 for group in groups)
        print(f"{limit}: {len(groups)} grupos ({single} de una cara), {wrong} caras mezcladas {dict(mixed)}")

    results = [video for video in pv.Store(folder).results() if video["settings"]["version"] == pv.VERSION]
    done = {entry["key"] for entry in saved}
    left = [
        (item, video["id"])
        for video in results
        for item in video["appearances"]
        if item["key"] not in done and pv.height(item) >= pv.MIN_HEIGHT and item["seen"] >= pv.MIN_SEEN
    ]
    print("apariciones", sum(len(video["appearances"]) for video in results), "| sin guardar, grandes y repetidas", len(left))
    for limit in (0.5, 0.55, 0.6, 0.65, 0.7):
        groups = pv.link([pv.unit(item["center"]) for item, _ in left], limit)
        print(f"{limit}: {len(groups)} grupos, {len({(n, left[i][1]) for n, g in enumerate(groups) for i in g})} por vídeo")


if __name__ == "__main__":
    main()
