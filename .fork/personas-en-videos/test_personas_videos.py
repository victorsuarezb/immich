import tempfile
import unittest
from pathlib import Path

import personas_videos as pv


def vec(*values):
    return pv.unit([*values, *[0.0] * (8 - len(values))])


ANA, LUIS, STRANGER = vec(1), vec(0, 1), vec(0, 0, 1)


def face(frame, embedding, x=0.1):
    box = [x, 0.1, x + 0.1, 0.2]
    return {"frame": frame, "embedding": embedding, "quality": 50, "box": box, "size": [768, 576]}


def item(seen, height=100):
    return {"seen": seen, "box": [0, 0, 0.1, height / 576], "size": [768, 576]}


class FakeImmich:
    url = "http://immich"
    public_url = "https://fotos"
    user = "admin"

    def __init__(self):
        self.stored = {"v1": [], "v2": []}
        self.names = {"p-ana": "Ana", "p-luis": "Luis"}
        self.calls = []

    def people(self):
        return [{"id": key, "name": name} for key, name in self.names.items()]

    def faces(self, video):
        return list(self.stored[video])

    def json(self, method, path, body=None, owner=None):
        self.calls.append((method, path, owner))
        if path == "/people":
            self.names["p-new"] = body["name"]
            return {"id": "p-new"}
        if method == "POST":
            person = {"id": body["personId"], "name": self.names[body["personId"]]}
            self.stored[body["assetId"]].append({"id": f"face-{len(self.calls)}", "person": person})
        else:
            for video, faces in self.stored.items():
                self.stored[video] = [f for f in faces if f["id"] != path.split("/")[-1]]


class Faces(unittest.TestCase):
    def test_joins_a_person_who_changes_little_by_little(self):
        groups = pv.cluster([face(0, vec(1)), face(1, vec(1, 0.6)), face(2, vec(1, 1.4)), face(3, vec(0.2, 1))])
        self.assertEqual(sorted(len(g["faces"]) for g in groups), [4])

    def test_two_faces_in_a_frame_are_two_people(self):
        self.assertEqual(len(pv.cluster([face(0, ANA), face(0, vec(1, 0.1)), face(1, ANA)])), 2)

    def test_no_faces(self):
        self.assertEqual(pv.cluster([]), [])

    def test_follows_someone_who_stays_in_place(self):
        turned = vec(1, 2.5)
        self.assertEqual(len(pv.cluster([face(0, ANA), face(1, turned)])), 1)
        self.assertEqual(len(pv.cluster([face(0, ANA), face(1, turned, x=0.6)])), 2)
        self.assertEqual(len(pv.cluster([face(0, ANA), face(5, turned)])), 2)
        self.assertEqual(len(pv.cluster([face(0, ANA), face(1, LUIS)])), 2)

    def test_links_without_chains_or_forbidden_pairs(self):
        chain = [vec(1), vec(1, 0.8), vec(1, 2.5), vec(0.1, 1)]
        self.assertEqual(sorted(map(sorted, pv.link(chain, 0.3))), [[0], [1, 2, 3]])
        self.assertEqual(sorted(map(sorted, pv.link(chain, 0.9))), [[0, 1, 2, 3]])
        together = pv.link([ANA, ANA, ANA], 0.9, apart=lambda i, j: (i, j) == (0, 1))
        self.assertEqual(sorted(map(len, together)), [1, 2])
        self.assertEqual(pv.link([], 0.5), [])

    def test_levels(self):
        known = {"ana": [ANA, ANA], "luis": [LUIS]}
        level = lambda vector, *about: pv.level(pv.match(vector, known), item(*about))
        self.assertEqual(level(ANA, 3), "sure")
        self.assertEqual(level(ANA, 1), "sure")
        self.assertEqual(level(ANA, 1, 40), "doubtful")
        self.assertEqual(level(vec(1, 0.95), 5), "doubtful")
        self.assertEqual(level(STRANGER, 5), "unknown")
        self.assertEqual(level(STRANGER, 2), "poor")
        self.assertEqual(level(STRANGER, 5, 40), "poor")
        self.assertEqual(pv.level(pv.match(ANA, {}), item(5)), "unknown")

    def test_spread(self):
        self.assertEqual(pv.spread(list(range(9)), 3), [0, 4, 8])
        self.assertEqual(pv.spread([1, 2], 3), [1, 2])


class Learning(unittest.TestCase):
    def test_follows_the_names_corrected_in_immich(self):
        detections, person = [], ["p-ana"]

        class Photos:
            def search(self, **query):
                return [{"id": "photo", "localDateTime": "1995"}]

            def faces(self, asset):
                box = {"boundingBoxX1": 10, "boundingBoxY1": 10, "boundingBoxX2": 30, "boundingBoxY2": 30}
                return [{"person": {"id": person[0]}, "imageWidth": 100, "imageHeight": 100, **box}]

            def bytes(self, path):
                return b""

        class Faces:
            def detect(self, image):
                detections.append(image)
                return [{"box": [0.1, 0.1, 0.3, 0.3], "embedding": ANA}]

        people = {"ana": {"name": "Ana", "ids": ["p-ana"]}, "luis": {"name": "Luis", "ids": ["p-luis"]}}
        with tempfile.TemporaryDirectory() as folder:
            store = pv.Store(Path(folder))
            learn = lambda: list(pv.load_references(Photos(), Faces(), store, people, 25, "m"))
            self.assertEqual(learn(), ["ana"])
            person[0] = "p-luis"
            self.assertEqual(learn(), ["luis"])
        self.assertEqual(len(detections), 1)


class Saving(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.immich = FakeImmich()
        self.people = {"ana": {"name": "Ana", "ids": ["p-ana"]}, "luis": {"name": "Luis", "ids": ["p-luis"]}}
        store = pv.Store(Path(self.temp.name))
        for video in ("v1", "v2"):
            appearances = [
                {
                    "key": f"{video}-{n}",
                    "picture": "x.jpg",
                    "box": [0.1, 0.1, 0.2, 0.3],
                    "size": [768, 576],
                    "second": 4,
                    "seen": 3,
                    "frames": [n],
                    "center": center,
                }
                for n, center in enumerate((ANA, STRANGER))
            ]
            data = {"id": video, "name": f"{video}.mp4", "owner": "carpeta", "appearances": appearances}
            pv.write_json(store.videos / f"{video}.json", data)

    def review(self):
        store = pv.Store(Path(self.temp.name))
        return pv.Review(self.immich, store, self.people, {"ana": [ANA], "luis": [LUIS]}, {"v1", "v2"})

    def test_groups_known_and_unknown_across_videos(self):
        data = self.review().data()
        self.assertEqual(data["immich"], "https://fotos")
        self.assertEqual([(g["person"], len(g["cards"])) for g in data["known"]], [("ana", 2)])
        self.assertEqual([len(g["cards"]) for g in data["unknown"]], [2])
        self.assertEqual(self.immich.calls, [])

    def test_saves_once_as_the_folder_and_undoes(self):
        review = self.review()
        choice = {"key": "v1-0", "person": "ana"}
        self.assertEqual(review.save([choice, choice]), {"saved": 1, "errors": []})
        self.assertEqual(self.immich.calls, [("POST", "/faces", "carpeta")])
        again = self.review()
        self.assertEqual(again.save([choice])["saved"], 0)
        self.assertEqual(len(again.data()["known"][0]["cards"]), 1)

        self.immich.stored["v1"].append({"id": "other", "person": {"id": "p-luis", "name": "Luis"}})
        pv.undo(self.immich, again.store, {"v1"})
        self.assertEqual([f["id"] for f in self.immich.stored["v1"]], ["other"])
        self.assertEqual(again.store.saved, [])

    def test_does_not_repeat_or_undo_what_was_already_there(self):
        review = self.review()
        self.immich.stored["v1"].append({"id": "mine", "person": {"id": "p-ana", "name": "Ana"}})
        self.assertEqual(review.save([{"key": "v1-0", "person": "ana"}])["saved"], 1)
        self.assertEqual(self.immich.calls, [])
        pv.undo(self.immich, review.store, {"v1"})
        self.assertEqual(len(self.immich.stored["v1"]), 1)

    def test_does_not_propose_who_is_already_in_the_video(self):
        self.immich.stored["v1"].append({"id": "mine", "person": {"id": "p-ana", "name": "Ana"}})
        self.assertNotIn("v1-0", self.review().items)

    def test_does_not_show_again_a_saved_face_after_a_new_analysis(self):
        self.review().save([{"key": "v1-1", "person": "luis"}])
        folder = Path(self.temp.name) / "videos"
        result = pv.read_json(folder / "v1.json", None)
        result["appearances"][1]["key"] = "v1-v2-0"
        pv.write_json(folder / "v1.json", result)
        self.assertNotIn("v1-v2-0", self.review().items)

    def test_folds_a_doubtful_face_when_who_is_in_the_video_looks_almost_the_same(self):
        folder = Path(self.temp.name) / "videos"
        for video in ("v1", "v2"):
            result = pv.read_json(folder / f"{video}.json", None)
            result["appearances"][0]["center"] = vec(1, 0.95)
            pv.write_json(folder / f"{video}.json", result)
        self.immich.stored["v1"].append({"id": "mine", "person": {"id": "p-luis", "name": "Luis"}})
        items = self.review().items
        self.assertEqual((items["v1-0"]["level"], items["v2-0"]["level"]), ("poor", "doubtful"))

    def test_creates_a_new_person_once_when_saving(self):
        choice = {"keys": ["v1-1"], "person": "tia nuria", "name": " Tía  Nuria "}
        self.assertEqual(self.review().save([choice, {**choice, "keys": ["v2-1"]}]), {"saved": 2, "errors": []})
        self.assertEqual([c[1:] for c in self.immich.calls], [("/people", None), ("/faces", "carpeta"), ("/faces", "carpeta")])
        self.assertEqual(self.immich.names["p-new"], "Tía Nuria")

    def test_does_not_create_who_was_just_added_in_immich(self):
        review = self.review()
        self.immich.names["p-other"] = "Tia Nuria"
        review.save([{"keys": ["v1-1"], "person": "tia nuria", "name": "Tía Nuria"}])
        self.assertEqual([c[1] for c in self.immich.calls], ["/faces"])

    def test_one_card_for_a_person_in_a_video(self):
        folder = Path(self.temp.name) / "videos"
        result = pv.read_json(folder / "v1.json", None)
        result["appearances"][1] = {**result["appearances"][0], "key": "v1-1", "frames": [7]}
        pv.write_json(folder / "v1.json", result)
        card = next(c for c in self.review().data()["known"][0]["cards"] if c["video"] == "v1")
        self.assertEqual((sorted(card["keys"]), card["seen"]), (["v1-0", "v1-1"], 6))

    def test_saves_the_marks_of_a_file_without_repeating(self):
        marks = [{"key": "v1-0", "person": "luis"}, {"key": "v2-1", "person": "ana"}, {"key": "gone", "person": "ana"}]
        path = Path(self.temp.name) / "marcas.json"
        pv.write_json(path, marks)
        self.immich.stored["v1"].append({"id": "mine", "person": {"id": "p-ana", "name": "Ana"}})
        for _ in range(2):
            store = pv.Store(Path(self.temp.name))
            pv.save_marks(pv.Review(self.immich, store, self.people, {}, {"v1", "v2"}, everything=True), path)
            self.assertEqual([call[0] for call in self.immich.calls], ["POST", "POST"])
            self.assertEqual({entry["key"] for entry in store.saved}, {"v1-0", "v2-1"})

    def test_remembers_dismissed_faces_after_a_new_analysis(self):
        store = pv.Store(Path(self.temp.name))
        store.dismiss(["v1-1"])
        store.forget_result("v1")
        store.forget_result("v1")
        self.assertEqual(len(store.dismissed_faces), 1)
        result = pv.read_json(store.videos / "v1.json", None)
        result["appearances"][1]["key"] = "v1-v3-4"
        pv.write_json(store.videos / "v1.json", result)
        self.assertEqual(sorted(self.review().items), ["v1-0", "v2-0", "v2-1"])

    def test_accepts_results_of_an_older_version(self):
        path = Path(self.temp.name) / "videos" / "v1.json"
        result = pv.read_json(path, None)
        for item in result["appearances"]:
            item.pop("frames", None)
            item["center"] = vec(0, 0, 1)
        pv.write_json(path, result)
        self.assertTrue(self.review().data()["unknown"])

    def test_explains_that_the_patch_is_missing(self):
        def refuse(*_args, **_kwargs):
            raise pv.ApiError(403, "Folder editing is only available when signed in")

        self.immich.json = refuse
        result = self.review().save([{"key": "v1-0", "person": "ana"}, {"key": "v2-0", "person": "ana"}])
        self.assertEqual((result["saved"], len(result["errors"])), (0, 1))

    def test_ignores_what_the_page_should_not_send(self):
        self.assertEqual(self.review().save([{"key": "zz", "person": "ana"}, {"key": "v1-0", "person": "x"}])["saved"], 0)


if __name__ == "__main__":
    unittest.main()
