#!/usr/bin/env python3
import json
import os
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parents[1]


def now_iso():
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def env(name):
    value = os.environ.get(name)
    if value in (None, ""):
        raise RuntimeError(f"Missing environment variable: {name}")
    return value


class SupabaseRest:
    def __init__(self):
        self.base = env("SUPABASE_URL").rstrip("/")
        self.key = env("SUPABASE_SERVICE_ROLE_KEY")
        self.session = requests.Session()
        self.session.headers.update({
            "apikey": self.key,
            "Authorization": f"Bearer {self.key}",
            "Content-Type": "application/json",
        })

    def insert(self, table, rows, prefer="return=representation"):
        res = self.session.post(
            f"{self.base}/rest/v1/{table}",
            headers={"Prefer": prefer},
            json=rows,
            timeout=60,
        )
        res.raise_for_status()
        return res.json() if res.text.strip() else []

    def upsert(self, table, rows, on_conflict):
        res = self.session.post(
            f"{self.base}/rest/v1/{table}",
            params={"on_conflict": on_conflict},
            headers={"Prefer": "resolution=merge-duplicates,return=representation"},
            json=rows,
            timeout=60,
        )
        res.raise_for_status()
        return res.json() if res.text.strip() else []

    def update(self, table, params, payload):
        res = self.session.patch(f"{self.base}/rest/v1/{table}", params=params, json=payload, timeout=60)
        res.raise_for_status()
        return res.json() if res.text.strip() else []


def main():
    sb = SupabaseRest()
    run_row = sb.insert("model_runs", [{
        "model_name": "factor_beta_engine",
        "cadence": "monthly",
        "status": "running",
        "details": {},
    }])[0]

    try:
        with tempfile.TemporaryDirectory() as td:
            out_path = Path(td) / "betas.json"
            cmd = [
                sys.executable,
                str(ROOT / "models" / "regress.py"),
                "--years",
                os.environ.get("JACKAL_BETA_WINDOW_YEARS", "2.0"),
                "--out",
                str(out_path),
            ]
            subprocess.run(cmd, check=True, cwd=str(ROOT), env=os.environ.copy())
            payload = json.loads(out_path.read_text())

        sb.upsert("factor_beta_snapshots", [{
            "vintage": payload["vintage"],
            "as_of": payload["as_of"],
            "payload": payload,
            "created_at": now_iso(),
        }], "vintage")

        sb.update(
            "model_runs",
            {"id": f"eq.{run_row['id']}"},
            {
                "status": "success",
                "finished_at": now_iso(),
                "details": {
                    "vintage": payload["vintage"],
                    "asOf": payload["as_of"],
                    "tickerCount": len(payload.get("betas") or {}),
                },
            },
        )
        print(json.dumps({"ok": True, "vintage": payload["vintage"]}))
    except Exception as exc:
        sb.update(
            "model_runs",
            {"id": f"eq.{run_row['id']}"},
            {"status": "failed", "finished_at": now_iso(), "details": {"error": str(exc)}},
        )
        raise


if __name__ == "__main__":
    main()
