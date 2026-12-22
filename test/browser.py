"""Playwright browser regression tests against the built frontend."""
import os
import re
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread
import unittest

from playwright.sync_api import expect, sync_playwright


class BrowserTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), partial(SimpleHTTPRequestHandler, directory="dist"))
        Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.addClassCleanup(cls.server.server_close)
        cls.addClassCleanup(cls.server.shutdown)
        cls.url = f"http://127.0.0.1:{cls.server.server_port}/keyring/"

    def test_unlock_add_reload_copy_import_and_idle_lock(self):
        with sync_playwright() as playwright:
            channel = os.getenv("KEYRING_TEST_BROWSER")
            browser = playwright.chromium.launch(channel=channel)
            page = browser.new_page(permissions=["clipboard-read", "clipboard-write"], accept_downloads=True)
            page.route("**/keyring/api/auth", lambda route: route.fulfill(json={"ok": True}))
            page.route(re.compile(r"^https://fonts\.(?:googleapis|gstatic)\.com/"), lambda route: route.abort())
            page.clock.install(time=0)
            page.clock.pause_at(59000)
            page.goto(self.url, wait_until="domcontentloaded")

            def unlock():
                page.get_by_label("Username").fill("ci@example.invalid")
                page.get_by_label("Password", exact=True).fill("fixture")
                page.get_by_role("button", name="Unlock vault").click()
                expect(page.get_by_title("Add account")).to_be_visible()

            unlock()
            page.get_by_title("Add account").click()
            seed = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"
            page.get_by_placeholder("JBSW Y3DP EHPK 3PXP").fill(
                f"otpauth://totp/Vector:alice?secret={seed}&issuer=Vector&digits=8"
            )
            page.get_by_role("button", name="Add to vault").click()
            expect(page.get_by_title("Tap to copy")).to_have_text("9426 7082")
            expect(page.get_by_role("status")).to_have_count(0)
            page.reload(wait_until="domcontentloaded")
            unlock()
            code = page.get_by_title("Tap to copy")
            expect(code).to_have_text("9426 7082")
            code.click()
            self.assertEqual(page.evaluate("navigator.clipboard.readText()"), "94267082")

            page.once("dialog", lambda dialog: dialog.accept())
            page.locator('input[type="file"]').set_input_files({
                "name": "replacement.json", "mimeType": "application/json",
                "buffer": b'{"version":1,"accounts":[]}',
            })
            expect(code).to_have_count(0)
            expect(page.get_by_role("status")).to_have_count(0)
            page.clock.fast_forward(300_001)
            expect(page.get_by_role("heading", name="Unlock Keyring")).to_be_visible()
            unlock()
            expect(page.get_by_text("No accounts yet")).to_be_visible()
            browser.close()


if __name__ == "__main__":
    unittest.main()
