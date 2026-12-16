#!/usr/bin/env python3
"""Set Antigravity's permission preset (auto/default/...) and allow the safe devlock commands in ~/.gemini/config/config.json. Run only while the app is quit."""
import json, pathlib, subprocess, sys

VALID = {"auto", "default", "request_review", "vetted", "turbo", "none"}
name = (sys.argv[1] if len(sys.argv) > 1 else "auto").lower()
if name not in VALID:
    sys.exit(f"preset must be one of {sorted(VALID)}")
if subprocess.run(["pgrep", "-x", "Antigravity"], capture_output=True).returncode == 0:
    sys.exit("Antigravity is running: run ag quit first, the app overwrites config.json")
p = pathlib.Path.home() / ".gemini/config/config.json"
cfg = json.loads(p.read_text())
cfg.setdefault("userSettings", {})["permissionPreset"] = f"AGENT_PERMISSION_PRESET_{name.upper()}"
# only these: `devlock run` starts any command, so it keeps asking
allow = cfg["userSettings"].setdefault("globalPermissionGrants", {}).setdefault("allow", [])
allow += [g for g in ("command(devlock build)", "command(devlock test)", "command(devlock status)", "command(devlock result)") if g not in allow]
p.write_text(json.dumps(cfg, indent=2) + "\n")
print(f"permissionPreset={cfg['userSettings']['permissionPreset']}")
