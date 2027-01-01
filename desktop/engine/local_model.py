"""The language model for the minutes and llama.cpp, which runs it. Both are kept by the program itself.

`python local_model.py FOLDER` downloads what is missing and prints the progress as
JSON lines. A download that was broken off goes on from where it stopped. Nothing is
used before its SHA-256 is right.
"""

import contextlib
import hashlib
import http.client
import json
import math
import msvcrt
import os
import secrets
import shutil
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

ENGINE = "llama-b13880"
ENGINE_FILE = {
    "url": "https://github.com/ggml-org/llama.cpp/releases/download/b13880/llama-b13880-bin-win-vulkan-x64.zip",
    "size": 31274323,
    "sha256": "7cdfd16bd222b31295d97ef27154d55a0604b097fa6231e773dd00152900b95a",
}
MODEL = "gemma-4-12b-it-qat-q4_0.gguf"
MODEL_FILE = {
    "url": "https://huggingface.co/google/gemma-4-12B-it-qat-q4_0-gguf/resolve/29d097773436b69ff9feafd636ab4cf873786537/" + MODEL,
    "size": 6975879296,
    "sha256": "93567e57a8fe10b23569b9d9ec38cd005deedf71e29477c421a4b83f418a538b",
}
SPARE = 2 << 30
"""Room that has to be left after the download: recordings need it too."""
KEPT = 1 << 30
"""The download stops rather than leave less than this."""

BLOCK = 1 << 20
TRIES = 10
"""Failures in a row, without one new byte, after which the download gives up."""

NO_RUNTIME = 0xC0000135
"""Exit code of a program whose libraries are not there."""


class Problem(Exception):
    """Something to tell the user in one line."""


class NotStarted(Problem):
    pass


def report(**event):
    print(json.dumps(event, ensure_ascii=False), flush=True)


def ready(folder):
    return (folder / ENGINE / "llama-server.exe").is_file() and (folder / MODEL).is_file()


def sha256(path, tell=lambda done: None):
    digest, done = hashlib.sha256(), 0
    with path.open("rb") as file:
        while block := file.read(BLOCK):
            digest.update(block)
            done += len(block)
            tell(done)
    return digest.hexdigest()


def fetch(file, part, tell, pause=10):
    """Load a file into `part`, going on from what is there."""
    failures, farthest = 0, 0
    while True:
        have = part.stat().st_size if part.exists() else 0
        if have == file["size"]:
            return
        if have > file["size"]:
            part.unlink()
            continue
        request = urllib.request.Request(file["url"], headers={"Range": f"bytes={have}-", "User-Agent": "pikov-live-stt"})
        got = 0
        try:
            with urllib.request.urlopen(request, timeout=60) as answer, part.open("ab" if answer.status == 206 else "wb") as out:
                have = have if answer.status == 206 else 0
                given = answer.headers.get("Content-Range")
                if answer.status == 206 and given and not given.startswith(f"bytes {have}-"):
                    raise Problem("The server sent another part of the file than asked. Start the download again.")
                while block := answer.read(BLOCK):
                    # A recording may be running; it must not run out of room.
                    if shutil.disk_usage(part.parent).free < KEPT:
                        raise Problem(f"The download stopped: the disk of {part.parent} is almost full.")
                    out.write(block)
                    got += len(block)
                    tell(have + got)
            reason = "the connection was closed"
        except urllib.error.HTTPError as error:
            reason = f"{error.code} {error.reason}"
        except (urllib.error.URLError, http.client.HTTPException, TimeoutError, ConnectionError) as error:
            reason = getattr(error, "reason", None) or error
        except OSError as error:
            raise Problem(f"Cannot write {part}: {error.strerror or error}") from error
        # A server that always begins anew and breaks off at the same place does not go on.
        failures = failures + 1 if have + got <= farthest or not got else 0
        farthest = max(farthest, have + got)
        if failures >= TRIES:
            raise Problem(f"The download does not go on: {reason}. Check the internet connection.")
        if not part.exists() or part.stat().st_size != file["size"]:
            time.sleep(pause)


def checked(file, part, tell):
    """The file is whole and is the one this program was made for."""
    fetch(file, part, tell)
    if sha256(part) != file["sha256"]:
        part.unlink()
        raise Problem("The downloaded file is damaged. Start the download again.")


def unpack(archive, folder):
    """The folder gets its name last, so a half-unpacked one is never used."""
    fresh = folder.with_name(folder.name + ".new")
    shutil.rmtree(fresh, ignore_errors=True)
    fresh.mkdir()
    with zipfile.ZipFile(archive) as files:
        for name in files.namelist():
            if name != Path(name).name:
                raise Problem(f"Unexpected name in the archive: {name}")
            with files.open(name) as source, (fresh / name).open("wb") as target:
                shutil.copyfileobj(source, target)
    shutil.rmtree(folder, ignore_errors=True)
    fresh.rename(folder)


@contextlib.contextmanager
def alone(folder):
    """Two programs must not write into the same files."""
    with (folder / "lock").open("a+b") as file:
        file.seek(0)
        try:
            msvcrt.locking(file.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError:
            raise Problem("The model is already being downloaded by another copy of the program.") from None
        try:
            yield
        finally:
            file.seek(0)
            msvcrt.locking(file.fileno(), msvcrt.LK_UNLCK, 1)


def download(folder):
    folder.mkdir(parents=True, exist_ok=True)
    with alone(folder):
        whole, told = ENGINE_FILE["size"] + MODEL_FILE["size"], [-1.0]
        parts = [(ENGINE_FILE, folder / "engine.zip.part"), (MODEL_FILE, folder / (MODEL + ".part"))]
        loaded = sum(part.stat().st_size for _, part in parts if part.exists())
        if not (folder / MODEL).exists() and shutil.disk_usage(folder).free < whole - loaded + SPARE:
            raise Problem(f"Not enough room on the disk: {math.ceil((whole - loaded + SPARE) / 1e8) / 10} GB are needed in {folder}.")

        def tell(before):
            def told_of(done):
                share = (before + done) / whole
                if share - told[0] >= 0.001:
                    told[0] = share
                    report(stage="downloading", progress=min(share, 1.0))

            return told_of

        if not (folder / ENGINE / "llama-server.exe").is_file():
            checked(*parts[0], tell(0))
            unpack(parts[0][1], folder / ENGINE)
            parts[0][1].unlink()
        if not (folder / MODEL).is_file():
            checked(*parts[1], tell(ENGINE_FILE["size"]))
            parts[1][1].replace(folder / MODEL)


def free_port():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


@contextlib.contextmanager
def server(folder, context, processor_only=False):
    """Run the model; gives (address, key). It answers only to this key and only on this computer."""
    port, key, log = free_port(), secrets.token_hex(24), folder / "server.log"
    command = [
        str(folder / ENGINE / "llama-server.exe"), "--model", str(folder / MODEL), "--host", "127.0.0.1", "--port", str(port),
        "--ctx-size", str(context), "--parallel", "1", "--reasoning", "off", "--offline", "--no-webui",
    ]
    # Settings of other programs for llama.cpp must not change this one.
    environment = {name: value for name, value in os.environ.items() if not name.startswith("LLAMA_")}
    with log.open("wb") as out:
        try:
            process = subprocess.Popen(
                command + (["--device", "none"] if processor_only else []), cwd=folder / ENGINE, env={**environment, "LLAMA_API_KEY": key},
                stdin=subprocess.DEVNULL, stdout=out, stderr=out, creationflags=subprocess.CREATE_NO_WINDOW,
            )
        except OSError as error:
            raise NotStarted(f"The model did not start: {error.strerror or error}") from error
        try:
            wait_for(process, port, log)
            yield f"http://127.0.0.1:{port}/v1", key
        finally:
            process.kill()
            process.wait()


def wait_for(process, port, log, limit=600):
    opener, give_up = urllib.request.build_opener(urllib.request.ProxyHandler({})), time.monotonic() + limit
    while time.monotonic() < give_up:
        if (code := process.poll()) is not None:
            if code == NO_RUNTIME:
                raise Problem("The Microsoft Visual C++ runtime is missing. Install it from https://aka.ms/vs/17/release/vc_redist.x64.exe")
            lines = [line for line in log.read_text(encoding="utf-8", errors="replace").splitlines() if line.strip()]
            raise NotStarted(f"The model did not start ({code}): {lines[-1] if lines else 'no message'}")
        try:
            with opener.open(f"http://127.0.0.1:{port}/health", timeout=5):
                return
        except (OSError, http.client.HTTPException):
            time.sleep(0.3)
    raise NotStarted("The model did not start in time.")


def main():
    try:
        download(Path(sys.argv[1]))
    except Problem as problem:
        sys.exit(str(problem))
    except OSError as error:
        sys.exit(f"{error.filename or sys.argv[1]}: {error.strerror or error}")
    report(done=True)


if __name__ == "__main__":
    main()
