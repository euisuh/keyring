from hashlib import scrypt
import os
import unittest
from unittest.mock import patch

from app import app


def verifier(password):
    salt = bytes(range(16))
    digest = scrypt(password.encode(), salt=salt, n=32768, r=8, p=3, dklen=32, maxmem=64 * 1024 * 1024)
    return {"KEYRING_CREDENTIAL_HASH": f"owner@example.com:{salt.hex()}:{digest.hex()}"}


class AuthSmokeTest(unittest.TestCase):
    def setUp(self):
        self.client = app.test_client()

    def test_health(self):
        response = self.client.get("/keyring/api/health")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.get_json(), {"status": "ok"})

    def test_auth_accepts_configured_credential(self):
        with patch.dict(os.environ, verifier("correct-horse")):
            response = self.client.post(
                "/keyring/api/auth",
                json={"id": "owner@example.com", "password": "correct-horse"},
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.get_json(), {"ok": True})

    def test_auth_rejects_invalid_credential(self):
        with patch.dict(os.environ, verifier("correct-horse")):
            response = self.client.post(
                "/keyring/api/auth",
                json={"id": "owner@example.com", "password": "wrong"},
            )

        self.assertEqual(response.status_code, 401)
        self.assertEqual(response.get_json(), {"error": "Invalid credentials"})

    def test_auth_handles_non_ascii_input(self):
        with patch.dict(os.environ, verifier("pässwört")):
            wrong = self.client.post("/keyring/api/auth", json={"id": "owner@example.com", "password": "ü"})
            right = self.client.post("/keyring/api/auth", json={"id": "owner@example.com", "password": "pässwört"})

        self.assertEqual(wrong.status_code, 401)
        self.assertEqual(right.status_code, 200)

    def test_auth_rejects_malformed_payloads(self):
        with patch.dict(os.environ, verifier("correct-horse")):
            for payload in ('["x"]', 'true', '{}', '{"id": 3, "password": "x"}',
                            r'{"id": "\ud800", "password": "x"}'):
                with self.subTest(payload=payload):
                    response = self.client.post("/keyring/api/auth", data=payload, content_type="application/json")
                    self.assertEqual(response.status_code, 400)
                    self.assertEqual(response.get_json(), {"error": "Invalid request"})

    def test_auth_reports_missing_server_credential(self):
        with patch.dict(os.environ, {}, clear=True):
            response = self.client.post(
                "/keyring/api/auth",
                json={"id": "owner@example.com", "password": "correct-horse"},
            )

        self.assertEqual(response.status_code, 500)
        self.assertEqual(response.get_json(), {"error": "Server misconfigured"})


if __name__ == "__main__":
    unittest.main()
