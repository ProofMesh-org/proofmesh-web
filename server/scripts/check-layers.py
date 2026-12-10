#!/usr/bin/env python3
"""Enforce compile-time crate dependency boundaries for the three-layer architecture."""

import json
import subprocess
import sys

FORBIDDEN = {
    "pm-model": {"axum", "hyper", "tower-http", "reqwest", "sqlx", "pm-data", "pm-service", "pm-router", "pm-server"},
    "pm-data": {"axum", "hyper", "tower-http", "pm-service", "pm-router", "pm-server"},
    "pm-service": {"axum", "hyper", "tower-http", "pm-router", "pm-server"},
    "pm-router": {"pm-data", "pm-server"},
}


def main() -> int:
    raw = subprocess.check_output(
        ["cargo", "metadata", "--no-deps", "--format-version", "1"],
        text=True,
        encoding="utf-8",
    )
    metadata = json.loads(raw)
    violations = []
    for pkg in metadata.get("packages", []):
        name = pkg["name"]
        banned = FORBIDDEN.get(name)
        if not banned:
            continue
        deps = {dep["name"] for dep in pkg.get("dependencies", [])}
        hit = sorted(deps & banned)
        if hit:
            violations.append(f"{name} must not depend on {', '.join(hit)}")

    if violations:
        for v in violations:
            print(f"LAYER VIOLATION: {v}", file=sys.stderr)
        return 1
    print("Layer dependency check passed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
