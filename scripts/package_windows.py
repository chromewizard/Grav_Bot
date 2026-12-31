#!/usr/bin/env python3
"""Build a portable Windows x64 ZIP from the project source and a pinned Electron archive.

    python3 package_windows.py SOURCE electron-v45.1.0-win32-x64.zip OUT_DIR

No downloads or installs. Use Python 3.10+ with zlib. With identical inputs and
tool versions the ZIP is reproducible. Full verification runs before publishing
the ZIP in OUT_DIR. The extracted folder runs in place and uses per-user profiles.
"""
import argparse
import hashlib
import io
import json
from pathlib import Path
import re
import struct
from tempfile import TemporaryDirectory
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

ELECTRON = "45.1.0"
# electron@45.1.0/checksums.json, electron-v45.1.0-win32-x64.zip
SHA256 = "55eaba17abff7b5bba6c3bbc85068967379024fe742fe9c7fdba9118922ccbe2"
NAME = "Grav Bot Teams"
BOARD = "Team Board.html"
RUNTIME = (
    "main.js", "teams.js", "renderer/teams.mjs", "preload.js", "providers.js", "planner.js",
    "renderer/index.html", "renderer/styles.css", "renderer/app.js", "renderer/team-controls.mjs",
    "renderer/avatar-engine.mjs", "renderer/gravbot-icon.svg", "renderer/gravbot-icon.png",
    "seed/grav_bot_characters.json", BOARD,
)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(reader):
    result = hashlib.sha256()
    for chunk in iter(lambda: reader.read(1024 * 1024), b""):
        result.update(chunk)
    return result.hexdigest()


def start_here(version):
    guide = f"""GRAV BOT TEAMS    /    {version}    /    Windows x64 preview
Ian McLean    https://github.com/chromewizard/Grav_Bot

1   Unpack the whole folder
    On Windows 10 or 11 for x64 PCs, right-click the ZIP, choose Extract All
    and open the extracted Grav Bot Teams folder. Keep the executable,
    resources, locales and DLL files together. No installer is required.

    The app is a preview with no Grav Bot publisher signature. Keep Windows
    security protections enabled. If the app is blocked, you can still try
    Team Board.html in a browser. The board works independently of the app.

2   Try the five-file exercise without a model
    Open Team Board.html in a desktop browser. On Desktop, choose Run audit.
    Card 03 is on hold, yet it says “sent duplicate” without supporting
    evidence. Choose Remove false claim, then Recheck once. Approve check
    adds a rule to the next brief for this deck. Choose View team brief,
    then Retire check if you wish. Export notes to keep a text copy.

    The board uses local checks with fictional files and browser storage.
    It does not run a model, change your files or send tasks to agents.
    Carry briefs and results between the board and your teams manually.

3   Open a team
    Start Grav Bot Teams.exe. Open Teams and select Local Lab. Select
    Grav Bot, then type the following trial request.

    Use Recursive Learning Audit Bot to audit the desktop plan.

    Choose PM plan to see the proposed roles and estimate. No model is
    needed to preview the plan. Open Desktop Room to view the team.
    Select Teams again to open Editorial or Engineering in another window.
    Teams have separate histories and workspaces but can share accounts.
    By default, profiles remain under %APPDATA%\\Grav Bot Teams\\profiles.

4   Ask for a live response
    Local Lab uses your local Ollama service at 127.0.0.1:11434 with
    llama3.1:8b-instruct-q4_K_M already installed. No cloud fallback is
    used in Local Lab. In Desktop Room, address a member by full name.
    For example, try this message when your model is ready.

    Recursive Learning Audit Bot, check revision 1. Card 03 is on hold.
    A note says “sent duplicate.” I have no file comparison or proof of
    sending. What would you ask for before closing the parent card?

    Only Local Lab is restricted to local Ollama. Other teams can share
    data with external providers and use paid credits. Verify your provider
    and model before sending. Use fictional examples for practice.
"""
    return guide.replace("\n", "\r\n").encode("utf-8-sig")


def source_data(source):
    pkg = json.loads((source / "package.json").read_text(encoding="utf-8"))
    require(pkg.get("devDependencies", {}).get("electron") == ELECTRON, "Electron version mismatch")
    require(pkg["main"] == "main.js" and pkg["productName"] == NAME, "Unexpected app entry or name")
    require(re.fullmatch(r"\d+\.\d+\.\d+(?:-preview\.\d+)?", pkg["version"]), "Unexpected version")
    manifest = {key: pkg[key] for key in ("name", "productName", "version", "description", "main")}
    payload = {"package.json": (json.dumps(manifest, indent=2) + "\n").encode()}
    for name in RUNTIME:
        path = source / name
        require(path.is_file() and path.resolve() == path, "Missing or linked file: " + name)
        payload[name] = path.read_bytes()
    seed = json.loads(payload["seed/grav_bot_characters.json"])
    require(len(seed["roster"]) == 21 and all(not v for v in seed["transcripts"].values()),
            "Expected clean example roster with empty transcripts")
    files = {"resources/app/" + name: data for name, data in payload.items()}
    files[BOARD] = payload[BOARD]
    files["Start here.txt"] = start_here(pkg["version"])
    return pkg["version"], files


def check_pe(exe):
    # Read only the header from the trusted and checksum-verified distribution.
    header = exe.read(4096)
    require(header[:2] == b"MZ", "Windows executable missing")
    offset = struct.unpack_from("<I", header, 0x3c)[0]
    require(header[offset:offset + 4] == b"PE\x00\x00" and
            struct.unpack_from("<H", header, offset + 4)[0] == 0x8664 and
            struct.unpack_from("<H", header, offset + 24)[0] == 0x20b,
            "Expected a Windows x64 PE32+ executable")


def package(source, runtime, output_dir):
    version, files = source_data(source)
    filename = f"Grav-Bot-Teams-{version}-Windows-x64.zip"
    output_dir.mkdir(parents=True, exist_ok=True)
    with runtime.open("rb") as reader:
        require(digest(reader) == SHA256, "Unexpected Electron archive SHA-256")
        reader.seek(0)
        with ZipFile(reader) as official, TemporaryDirectory(dir=output_dir) as stage:
            archive = Path(stage) / filename
            originals = {p.filename for p in official.infolist() if not p.is_dir()}
            require({"LICENSE", "LICENSES.chromium.html", "electron.exe", "version",
                     "resources/default_app.asar", "locales/en-US.pak", "icudtl.dat"} <= originals,
                    "Incomplete Electron distribution")
            require(official.read("version").decode().strip() == ELECTRON, "Bad runtime version")
            with official.open("electron.exe") as exe:
                check_pe(exe)
            runtime_map = {NAME + ".exe" if name == "electron.exe" else name: name
                           for name in originals if name != "resources/default_app.asar"}
            require(not files.keys() & runtime_map.keys(), "Conflicting file in runtime")
            expected = {}
            with ZipFile(archive, "w") as package_file:
                for name in sorted(runtime_map.keys() | files.keys()):
                    info = ZipInfo(NAME + "/" + name, date_time=(1980, 1, 1, 0, 0, 0))
                    info.create_system = 0
                    info.external_attr = 0x20
                    info.compress_type = ZIP_DEFLATED
                    data = official.open(runtime_map[name]) if name in runtime_map else io.BytesIO(files[name])
                    sha = hashlib.sha256()
                    with data, package_file.open(info, "w") as writer:
                        for chunk in iter(lambda: data.read(1024 * 1024), b""):
                            sha.update(chunk)
                            writer.write(chunk)
                    expected[info.filename] = sha.hexdigest()
            with ZipFile(archive) as result:
                require(sorted(result.namelist()) == sorted(expected), "Unexpected ZIP manifest")
                for name, sha in expected.items():
                    with result.open(name) as item:
                        require(digest(item) == sha, "Invalid packaged bytes: " + name)
                with result.open(NAME + "/" + NAME + ".exe") as exe:
                    check_pe(exe)
            with archive.open("rb") as ready:
                line = f"{digest(ready)}  {filename}\n"
            archive.replace(output_dir / filename)
            (output_dir / (filename + ".sha256")).write_bytes(line.encode("ascii"))
    print(f"Verified {len(expected)} files, Windows x64, Electron {ELECTRON}.")
    print(line, end="")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("source", "runtime", "output_dir"):
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    package(args.source.resolve(), args.runtime, args.output_dir)
