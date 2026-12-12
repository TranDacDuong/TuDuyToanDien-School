"""MindUp laptop bridge. Reads Tuya Cloud by default."""
import argparse
import hashlib
import hmac
import http.client
import json
import re
import time
from pathlib import Path


SUPABASE_HOST = "lgydjaaqfxqzgbdpqvkp.supabase.co"
TUYA_HOST = "openapi-sg.iotbing.com"
DEVICE_ID = "a3094293f188535c7azuo2"
CHANNEL = {"open": "switch_1", "close": "switch_2", "stop": "switch_3"}


def request(host, method, path, headers, body=b""):
    connection = http.client.HTTPSConnection(host, timeout=3)
    try:
        connection.request(method, path, body=body or None, headers=headers)
        response = connection.getresponse()
        if response.status != 200:
            raise RuntimeError(f"HTTP {response.status}")
        return json.loads(response.read(65536))
    finally:
        connection.close()


class Tuya:
    def __init__(self, client_id, client_secret):
        self.client_id = client_id
        self.secret = client_secret.encode()
        self.token = ""
        self.renew_at = 0

    def signed_request(self, method, path, body=b""):
        timestamp = str(time.time_ns() // 1_000_000)
        message = "\n".join((method, hashlib.sha256(body).hexdigest(), "", path))
        signed = (self.client_id + self.token + timestamp + message).encode()
        headers = {
            "client_id": self.client_id,
            "t": timestamp,
            "sign_method": "HMAC-SHA256",
            "sign": hmac.new(self.secret, signed, hashlib.sha256).hexdigest().upper(),
            "Content-Type": "application/json",
        }
        if self.token:
            headers["access_token"] = self.token
        return request(TUYA_HOST, method, path, headers, body)

    def online(self):
        if time.monotonic() >= self.renew_at:
            self.token = ""
            token = self.signed_request("GET", "/v1.0/token?grant_type=1")
            if not token.get("success"):
                raise RuntimeError("Tuya authentication failed")
            self.token = token["result"]["access_token"]
            self.renew_at = time.monotonic() + max(0, token["result"]["expire_time"] - 60)
        reply = self.signed_request("GET", f"/v1.0/devices/{DEVICE_ID}")
        if not reply.get("success"):
            self.renew_at = 0
            raise RuntimeError("Tuya device query failed")
        return reply["result"]["online"] is True

    def dispatch(self, action, deadline):
        if action != "stop":
            state = self.signed_request("GET", f"/v1.0/iot-03/devices/{DEVICE_ID}/status")
            switches = {row["code"]: row["value"] for row in state.get("result", [])}
            if not state.get("success") or any(switches.get(code) is not False for code in CHANNEL.values()):
                return "rejected"
        if time.monotonic() >= deadline:
            return "expired"
        body = json.dumps({"commands": [{"code": CHANNEL[action], "value": True}]}).encode()
        reply = self.signed_request("POST", f"/v1.0/iot-03/devices/{DEVICE_ID}/commands", body)
        if reply.get("success") is True and reply.get("result") is True:
            return "accepted"
        if reply.get("success") is False:
            return "rejected"
        return "unknown"


def run(config, once=False):
    tuya = Tuya(config["tuya_access_id"], config["tuya_access_secret"])
    token = config["bridge_token"]
    if not re.fullmatch(r"[0-9a-f]{64}", token):
        raise ValueError("Bridge token must be 32 random bytes encoded in hex")
    anon_key = config["supabase_anon_key"]
    headers = {"apikey": anon_key, "Content-Type": "application/json"}
    enable_commands = config.get("enable_commands") is True and not once

    def rpc(**params):
        return request(SUPABASE_HOST, "POST", "/rest/v1/rpc/roller_door_worker",
                       headers, json.dumps({"p_token": token, **params}).encode())

    online = None
    next_status = 0
    while True:
        try:
            if time.monotonic() >= next_status:
                online = None
                next_status = time.monotonic() + 12
                try:
                    online = tuya.online()
                except (OSError, ValueError, KeyError, RuntimeError, http.client.HTTPException) as exc:
                    print(f"Tuya status unavailable ({type(exc).__name__})", flush=True)

            started = time.monotonic()
            job = rpc(p_device_online=online, p_control_enabled=enable_commands and online is not None)
            if once:
                print(f"Supabase bridge connected. Tuya online: {online}.", flush=True)
                return
            if job and enable_commands:
                remaining = job["remaining_ms"] / 1000 - (time.monotonic() - started)
                result = "expired"
                if remaining > 0.25:
                    try:
                        result = tuya.dispatch(job["action"], started + job["remaining_ms"] / 1000)
                    except (OSError, ValueError, KeyError, RuntimeError, http.client.HTTPException):
                        result = "unknown"
                rpc(p_id=job["id"], p_result=result)
                print(f"Door command {job['id']}: {result}", flush=True)
        except (OSError, ValueError, KeyError, RuntimeError, http.client.HTTPException) as exc:
            print(f"Bridge request failed ({type(exc).__name__})", flush=True)
            if once:
                raise SystemExit(1) from None
        time.sleep(3 if enable_commands else 8)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, required=True)
    parser.add_argument("--once", action="store_true", help="Check connectivity without claiming commands")
    args = parser.parse_args()
    run(json.loads(args.config.read_text(encoding="utf-8-sig")), args.once)
