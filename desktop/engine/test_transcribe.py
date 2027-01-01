import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


class TranscribeTest(unittest.TestCase):
    @unittest.skipUnless(shutil.which("ffmpeg"), "needs ffmpeg")
    def test_a_file_without_sound_is_named_in_plain_words(self):
        with tempfile.TemporaryDirectory() as folder:
            for content in (b"", b"just a letter, not a recording"):
                (Path(folder) / "import.wav").write_bytes(content)
                done = subprocess.run(
                    [sys.executable, Path(__file__).with_name("transcribe_meeting.py"), folder, "--audio", "import.wav"],
                    capture_output=True, text=True,
                )
                self.assertEqual(
                    [done.returncode, done.stderr.strip()], [1, "The file has no sound that the program can read."]
                )


if __name__ == "__main__":
    unittest.main()
