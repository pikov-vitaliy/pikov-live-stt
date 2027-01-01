import contextlib
import hashlib
import http.server
import io
import re
import tempfile
import threading
import unittest
import zipfile
from pathlib import Path
from unittest import mock

import local_model

MODEL = bytes(range(256)) * 20000


def archive(*names):
    data = io.BytesIO()
    with zipfile.ZipFile(data, "w") as files:
        for name in names:
            files.writestr(name, b"program")
    return data.getvalue()


class Shop(http.server.BaseHTTPRequestHandler):
    """Gives the files; breaks the connection after `cut` bytes as often as `breaks` says."""

    files, asked, cut, breaks, shift = {}, [], 0, 0, 0
    whole = False

    def log_message(self, *_):
        pass

    def do_GET(self):
        begin = int(re.fullmatch(r"bytes=(\d+)-", self.headers["Range"])[1])
        Shop.asked.append((self.path, begin))
        body = Shop.files.get(self.path)
        if body is None:
            self.send_error(404)
            return
        if Shop.whole:
            begin = 0
        self.send_response(200 if Shop.whole else 206)
        self.send_header("Content-Length", str(len(body) - begin))
        self.send_header("Content-Range", f"bytes {begin + Shop.shift}-{len(body) - 1}/{len(body)}")
        self.end_headers()
        if Shop.breaks:
            Shop.breaks -= 1
            self.wfile.write(body[begin : begin + Shop.cut])
            self.close_connection = True
            return
        self.wfile.write(body[begin:])


class DownloadTest(unittest.TestCase):
    def setUp(self):
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Shop)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder, self.address = Path(folder.name, "Мои данные"), f"http://127.0.0.1:{server.server_port}"
        Shop.files, Shop.asked, Shop.breaks, Shop.cut = {}, [], 0, 3 << 20
        self.offer(archive("llama-server.exe", "ggml.dll"), MODEL)
        for target, value in ((local_model.time, "sleep"), (local_model, "report")):
            patch = mock.patch.object(target, value)
            setattr(self, value, patch.start())
            self.addCleanup(patch.stop)

    def offer(self, engine, model, **wrong):
        for name, path, body in (("ENGINE_FILE", "/engine", engine), ("MODEL_FILE", "/model", model)):
            Shop.files[path] = body
            file = {"url": self.address + path, "size": len(body), "sha256": wrong.get(name) or hashlib.sha256(body).hexdigest()}
            patch = mock.patch.object(local_model, name, file)
            patch.start()
            self.addCleanup(patch.stop)

    def test_everything_arrives_and_nothing_is_loaded_twice(self):
        self.assertFalse(local_model.ready(self.folder))
        local_model.download(self.folder)
        self.assertTrue(local_model.ready(self.folder))
        self.assertEqual((self.folder / local_model.MODEL).read_bytes(), MODEL)
        self.assertEqual(sorted(p.name for p in self.folder.iterdir()), sorted([local_model.MODEL, local_model.ENGINE, "lock"]))
        shares = [call.kwargs["progress"] for call in self.report.call_args_list]
        self.assertEqual((shares, shares[-1]), (sorted(shares), 1.0))
        asked = len(Shop.asked)
        local_model.download(self.folder)
        self.assertEqual(len(Shop.asked), asked)

    def test_a_broken_download_goes_on_from_where_it_was(self):
        Shop.breaks = 2
        local_model.download(self.folder)
        self.assertEqual((self.folder / local_model.MODEL).read_bytes(), MODEL)
        begins = [begin for path, begin in Shop.asked if path == "/model"]
        self.assertEqual((begins[0], begins == sorted(set(begins)), len(begins) > 1), (0, True, True))

    def test_a_file_that_is_not_the_right_one_is_not_used(self):
        self.offer(archive("llama-server.exe"), MODEL, MODEL_FILE="0" * 64)
        with self.assertRaisesRegex(local_model.Problem, "damaged"):
            local_model.download(self.folder)
        self.assertFalse(local_model.ready(self.folder))
        self.assertEqual(list(self.folder.glob("*.gguf*")), [])

    def test_an_archive_writes_only_into_its_folder(self):
        for name in ("../evil.exe", "sub/evil.exe", "C:/evil.exe"):
            self.offer(archive("llama-server.exe", name), MODEL)
            with self.assertRaisesRegex(local_model.Problem, "Unexpected name"):
                local_model.download(self.folder)
            self.assertFalse((self.folder / local_model.ENGINE).exists(), name)
            (self.folder / "engine.zip.part").unlink()

    def test_it_gives_up_with_the_reason(self):
        del Shop.files["/engine"]
        with self.assertRaisesRegex(local_model.Problem, "does not go on: 404"):
            local_model.download(self.folder)
        self.assertEqual(len(Shop.asked), local_model.TRIES)

    def test_a_full_disk_is_told_before_the_download(self):
        with mock.patch.object(local_model.shutil, "disk_usage", return_value=mock.Mock(free=len(MODEL) + 1)):
            with self.assertRaisesRegex(local_model.Problem, "Not enough room"):
                local_model.download(self.folder)
        self.assertEqual(Shop.asked, [])

    def test_a_disk_that_fills_up_meanwhile_keeps_room_for_recordings(self):
        plenty, little = mock.Mock(free=1 << 40), mock.Mock(free=local_model.KEPT - 1)
        with mock.patch.object(local_model.shutil, "disk_usage", side_effect=[plenty, plenty, plenty, little]):
            with self.assertRaisesRegex(local_model.Problem, "almost full"):
                local_model.download(self.folder)
        part = self.folder / (local_model.MODEL + ".part")
        self.assertGreater(part.stat().st_size, 0)
        local_model.download(self.folder)
        self.assertEqual((self.folder / local_model.MODEL).read_bytes(), MODEL)

    def test_a_server_that_always_begins_anew_is_given_up(self):
        Shop.whole, Shop.breaks, Shop.cut = True, 1000, 2 << 20
        self.addCleanup(setattr, Shop, "whole", False)
        with self.assertRaisesRegex(local_model.Problem, "does not go on"):
            local_model.download(self.folder)

    def test_a_part_from_another_place_is_not_added(self):
        Shop.shift, Shop.breaks = 1, 1
        self.addCleanup(setattr, Shop, "shift", 0)
        with self.assertRaisesRegex(local_model.Problem, "another part"):
            local_model.download(self.folder)

    def test_two_programs_do_not_load_into_one_file(self):
        self.folder.mkdir()
        with local_model.alone(self.folder), self.assertRaisesRegex(local_model.Problem, "another copy"):
            local_model.download(self.folder)
        local_model.download(self.folder)

    def test_the_program_says_why_it_stopped(self):
        del Shop.files["/engine"]
        with mock.patch("sys.argv", ["local_model.py", str(self.folder)]), self.assertRaises(SystemExit) as stopped, contextlib.redirect_stdout(io.StringIO()):
            local_model.main()
        self.assertIn("404", str(stopped.exception))

    def test_a_model_that_does_not_start_is_named(self):
        (self.folder / local_model.ENGINE).mkdir(parents=True)
        process = mock.Mock()
        process.poll.return_value = 1
        (self.folder / "server.log").write_text("loading\nout of memory\n\n", encoding="utf-8")
        with self.assertRaisesRegex(local_model.NotStarted, "out of memory"):
            local_model.wait_for(process, 1, self.folder / "server.log")
        process.poll.return_value = local_model.NO_RUNTIME
        with self.assertRaisesRegex(local_model.Problem, "Visual C"):
            local_model.wait_for(process, 1, self.folder / "server.log")


if __name__ == "__main__":
    unittest.main()
