"""Playwright browser regression tests against the built frontend."""
import json
import os
import re
import shutil
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread
import unittest

from playwright.sync_api import expect, sync_playwright


def until(page, check, arg=None):
    # wait_for_function only waits for a returned Promise to settle, not for it to resolve
    # truthy, so poll inside the page for conditions that are async.
    page.wait_for_function(
        f"async (arg) => {{ const check = {check}; while (!(await check(arg))) await new Promise((r) => setTimeout(r, 50)); return true; }}",
        arg=arg,
    )


class RebuildRequestHandler(SimpleHTTPRequestHandler):
    def end_headers(self):
        # Keep the HTTP cache from supplying a shell from before the rebuild.
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


class BrowserTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), partial(SimpleHTTPRequestHandler, directory="dist"))
        Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.addClassCleanup(cls.server.server_close)
        cls.addClassCleanup(cls.server.shutdown)
        cls.url = f"http://127.0.0.1:{cls.server.server_port}/keyring/"

    def confirm(self, page, message=None):
        dialog = page.get_by_role("dialog", name="Confirm vault action")
        if message:
            expect(dialog).to_contain_text(message)
        dialog.get_by_role("button", name="Confirm", exact=True).click()

    def test_auto_lock_dismisses_confirmation_without_replacing_vault(self):
        with sync_playwright() as playwright:
            page = self.open_context(playwright).new_page()
            page.clock.install()
            page.goto(self.url)
            self.unlock(page)
            before = page.evaluate("localStorage.kr_vault")
            self.import_file(page, b'{"version":1,"accounts":[]}')
            confirmation = page.get_by_role("dialog", name="Confirm vault action")
            expect(confirmation).to_contain_text("This replaces your current vault")
            page.clock.fast_forward(300_001)
            expect(page.get_by_role("heading", name="Unlock Keyring")).to_be_visible()
            expect(confirmation).to_have_count(0)
            self.assertEqual(page.evaluate("localStorage.kr_vault"), before)

    def test_unlock_add_reload_copy_import_and_idle_lock(self):
        with sync_playwright() as playwright:
            # Use full Chromium for real tab activation in the clipboard test.
            channel = os.getenv("KEYRING_TEST_BROWSER") or "chromium"
            browser = playwright.chromium.launch(channel=channel)
            context = browser.new_context(permissions=["clipboard-read", "clipboard-write"], accept_downloads=True)
            page = context.new_page()
            page.clock.install(time=0)
            # Playwright's Python clock takes Unix seconds for absolute times.
            page.clock.pause_at(59)
            page.goto(self.url, wait_until="domcontentloaded")

            def unlock():
                page.get_by_label("Username").fill("ci@example.invalid")
                page.get_by_label("Password", exact=True).fill("fixture-password")
                confirm = page.get_by_label("Confirm new password")
                if confirm.count():
                    confirm.fill("fixture-password")
                page.get_by_role("button", name="Unlock vault").click()
                expect(page.get_by_title("Add account")).to_be_visible()

            unlock()
            page.get_by_title("Add account").click()
            seed = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"
            page.get_by_placeholder("JBSW Y3DP EHPK 3PXP").fill(
                f"otpauth://totp/Vector:alice?secret={seed}&issuer=Vector&digits=8"
            )
            page.get_by_role("button", name="Add to vault").click()
            expect(page.get_by_title("Tap to copy")).to_have_text("9428 7082")
            expect(page.get_by_role("status")).to_have_count(0)
            page.reload(wait_until="domcontentloaded")
            unlock()
            code = page.get_by_title("Tap to copy")
            expect(code).to_have_text("9428 7082")
            code.click()
            self.assertEqual(page.evaluate("navigator.clipboard.readText()"), "94287082")

            other = context.new_page()
            other.goto(self.url)
            other.bring_to_front()
            cdp = context.new_cdp_session(page)
            cdp.send("Emulation.setFocusEmulationEnabled", {"enabled": False})
            page.wait_for_function("!document.hasFocus()")
            page.clock.fast_forward(30_001)
            self.assertEqual(other.evaluate("navigator.clipboard.readText()"), "94287082")
            page.bring_to_front()
            until(page, "async () => (await navigator.clipboard.readText()) === ''")
            cdp.detach()
            other.close()

            page.locator('input[type="file"]').set_input_files({
                "name": "replacement.json", "mimeType": "application/json",
                "buffer": b'{"version":1,"accounts":[]}',
            })
            self.confirm(page)
            expect(code).to_have_count(0)
            expect(page.get_by_role("status")).to_have_count(0)
            page.clock.fast_forward(300_001)
            expect(page.get_by_role("heading", name="Unlock Keyring")).to_be_visible()
            unlock()
            expect(page.get_by_text("No accounts yet")).to_be_visible()
            browser.close()


    def open_context(self, playwright):
        browser = playwright.chromium.launch(channel=os.getenv("KEYRING_TEST_BROWSER"))
        return browser.new_context(accept_downloads=True)

    def submit(self, page, password, old_password=None, button="Unlock vault"):
        page.get_by_label("Username").fill("ci@example.invalid")
        page.get_by_label("Password", exact=True).fill(password)
        if old_password is not None:
            page.get_by_label("Old vault password").fill(old_password)
        confirm = page.get_by_label("Confirm new password")
        if confirm.count():
            confirm.fill(password)
        page.get_by_role("button", name=button, exact=True).click()

    def unlock(self, page, password="fixture-password", old_password=None):
        self.submit(page, password, old_password)
        expect(page.get_by_title("Add account")).to_be_visible()

    def import_file(self, page, payload):
        page.locator('.app > input[type="file"]').set_input_files({
            "name": "vault.json", "mimeType": "application/json", "buffer": payload,
        })

    def test_camera_scan_offered_without_barcode_detector(self):
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(
                channel=os.getenv("KEYRING_TEST_BROWSER"),
                args=["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"],
            )
            page = browser.new_context(permissions=["camera"]).new_page()
            page.add_init_script("delete window.BarcodeDetector")
            page.goto(self.url)
            self.unlock(page)
            page.get_by_title("Add account").click()
            page.get_by_role("button", name="Scan QR with camera").click()
            until(page, "() => { const v = document.querySelector('video'); return v && v.videoWidth > 0; }")
            expect(page.get_by_text("Could not")).to_have_count(0)

    def test_import_merge_keeps_existing_accounts(self):
        with sync_playwright() as playwright:
            page = self.open_context(playwright).new_page()
            page.goto(self.url)
            self.unlock(page)
            page.get_by_title("Add account").click()
            page.get_by_placeholder("JBSW Y3DP EHPK 3PXP").fill("otpauth://totp/Keep:alice?secret=JBSWY3DPEHPK3PXP&issuer=Keep")
            page.get_by_role("button", name="Add to vault").click()
            expect(page.get_by_text("Keep added", exact=True)).to_be_visible()
            self.import_file(page, json.dumps({"version": 1, "accounts": [
                {"issuer": "Keep", "account": "alice", "seed": "JBSWY3DPEHPK3PXP"},
                {"issuer": "Added", "account": "bob", "seed": "GEZDGNBVGY3TQOJQ"},
            ]}).encode())
            dialog = page.get_by_role("dialog", name="Confirm vault action")
            dialog.get_by_role("button", name="Merge", exact=True).click()
            expect(page.get_by_text("Merged 1 new entries", exact=True)).to_be_visible()
            expect(page.get_by_text("Keep", exact=True)).to_have_count(1)
            expect(page.get_by_text("Added", exact=True)).to_have_count(1)

    def add_uri(self, page, issuer):
        page.get_by_title("Add account").click()
        page.get_by_placeholder("JBSW Y3DP EHPK 3PXP").fill(f"otpauth://totp/{issuer}:alice?secret=JBSWY3DPEHPK3PXP")
        page.get_by_role("button", name="Add to vault").click()

    def test_adding_the_same_account_twice_is_rejected(self):
        with sync_playwright() as playwright:
            page = self.open_context(playwright).new_page()
            page.goto(self.url)
            self.unlock(page)
            self.add_uri(page, "Once")
            expect(page.get_by_text("Once added", exact=True)).to_be_visible()
            self.add_uri(page, "Twice")
            expect(page.get_by_text("Already in vault", exact=True)).to_be_visible()
            expect(page.get_by_text("Twice", exact=True)).to_have_count(0)

    def test_stale_tab_can_merge_pending_changes(self):
        with sync_playwright() as playwright:
            context = self.open_context(playwright)
            first = context.new_page()
            second = context.new_page()
            first.goto(self.url)
            self.unlock(first)
            second.goto(self.url)
            self.unlock(second)
            self.add_uri(first, "First")
            expect(first.get_by_text("First added", exact=True)).to_be_visible()
            self.add_uri(second, "Second")
            expect(second.get_by_role("status")).to_contain_text("Vault changed in another tab.")
            second.get_by_role("button", name="Reload and merge my changes").click()
            expect(second.get_by_text("Second", exact=True)).to_be_visible()
            expect(second.get_by_text("First", exact=True)).to_be_visible()
            expect(second.get_by_role("button", name="Reload and merge my changes")).to_have_count(0)

    def test_stale_write_retained_after_timed_lock(self):
        with sync_playwright() as playwright:
            context = self.open_context(playwright)
            first = context.new_page()
            second = context.new_page()
            first.goto(self.url)
            self.unlock(first)
            second.clock.install()
            second.goto(self.url)
            self.unlock(second)
            for page, issuer in [(first, "First"), (second, "Second")]:
                page.get_by_title("Add account").click()
                page.get_by_placeholder("JBSW Y3DP EHPK 3PXP").fill(
                    f"otpauth://totp/{issuer}:alice?secret=JBSWY3DPEHPK3PXP"
                )
                page.get_by_role("button", name="Add to vault").click()
                if page == first:
                    expect(page.get_by_text("First added", exact=True)).to_be_visible()
            expect(second.get_by_role("status")).to_contain_text("Unsaved changes.")
            expect(second.get_by_role("status")).to_contain_text("Vault changed in another tab.")
            second.clock.fast_forward(300_001)
            expect(second.get_by_role("heading", name="Unlock Keyring")).to_be_visible()
            second.wait_for_function("localStorage.getItem('kr_vault_draft') !== null")
            self.assertNotIn("JBSWY3DPEHPK3PXP", second.evaluate("localStorage.kr_vault_draft"))
            self.unlock(second)
            expect(second.get_by_text("First", exact=True)).to_be_visible()
            expect(second.get_by_text("Second", exact=True)).to_have_count(0)
            second.get_by_role("button", name="Restore draft").click()
            self.confirm(second)
            expect(second.get_by_text("Second", exact=True)).to_be_visible()
            expect(second.get_by_role("button", name="Restore draft")).to_have_count(0)

    def test_autolock_does_not_duplicate_a_committed_save(self):
        with sync_playwright() as playwright:
            context = self.open_context(playwright)
            page = context.new_page()
            page.clock.install()
            page.goto(self.url)
            self.unlock(page)
            page.evaluate("""() => {
                const request = navigator.locks.request.bind(navigator.locks);
                navigator.locks.request = async (name, callback) => {
                    const result = await request(name, callback);
                    if (name === 'keyring-vault') {
                        await new Promise(resolve => { window.finishSave = resolve; });
                    }
                    return result;
                };
            }""")
            page.get_by_title("Add account").click()
            page.get_by_placeholder("JBSW Y3DP EHPK 3PXP").fill(
                "otpauth://totp/Committed:alice?secret=JBSWY3DPEHPK3PXP"
            )
            page.get_by_role("button", name="Add to vault").click()
            page.wait_for_function("window.finishSave !== undefined")
            page.clock.fast_forward(300_001)
            expect(page.get_by_role("heading", name="Unlock Keyring")).to_be_visible()
            page.evaluate("window.finishSave()")
            self.unlock(page)
            expect(page.get_by_text("Committed", exact=True)).to_be_visible()
            self.assertIsNone(page.evaluate("localStorage.getItem('kr_vault_draft')"))

    def test_old_password_and_encrypted_import_retry(self):
        with sync_playwright() as playwright:
            page = self.open_context(playwright).new_page()
            page.goto(self.url)
            self.unlock(page)
            page.get_by_title("Add account").click()
            page.get_by_placeholder("JBSW Y3DP EHPK 3PXP").fill(
                "otpauth://totp/Example:alice?secret=JBSWY3DPEHPK3PXP"
            )
            page.get_by_role("button", name="Add to vault").click()
            expect(page.get_by_text("Example added", exact=True)).to_be_visible()
            page.locator("header").get_by_role("button", name="C", exact=True).click()
            with page.expect_download() as exported:
                page.get_by_role("button", name="Export vault").click()
            payload = exported.value.path().read_bytes()
            page.reload()
            self.submit(page, "new-password")
            expect(page.get_by_label("Old vault password")).to_be_visible()
            self.unlock(page, "new-password", old_password="fixture-password")
            expect(page.get_by_text("Example", exact=True)).to_be_visible()
            self.import_file(page, payload)
            expect(page.get_by_role("dialog", name="Encrypted import")).to_be_visible()
            page.get_by_label("Export password").fill("wrong")
            page.get_by_role("button", name="Unlock export").click()
            expect(page.get_by_role("alert")).to_contain_text("Could not open the export")
            page.get_by_label("Export password").fill("fixture-password")
            page.get_by_role("button", name="Unlock export").click()
            self.confirm(page)
            expect(page.get_by_text("Imported 1 accounts")).to_be_visible()

    def test_reset_requires_verified_download(self):
        with sync_playwright() as playwright:
            page = self.open_context(playwright).new_page()
            page.goto(self.url)
            self.unlock(page)
            original = page.evaluate("localStorage.kr_vault")
            page.reload()
            self.submit(page, "new-password")
            expect(page.get_by_label("Old vault password")).to_be_visible()
            reset = "Download recovery or verify and reset"
            with page.expect_download() as recovery:
                self.submit(page, "new-password", button=reset)
            path = recovery.value.path()
            self.assertEqual(json.loads(path.read_text())["format"], "keyring-local-recovery")
            self.assertEqual(page.evaluate("localStorage.kr_vault"), original)
            picker = page.get_by_label("Downloaded recovery file")
            picker.set_input_files({"name": "wrong.json", "mimeType": "application/json", "buffer": b"{}"})
            self.submit(page, "new-password", button=reset)
            expect(page.get_by_role("alert")).to_contain_text("Select the recovery file")
            self.assertEqual(page.evaluate("localStorage.kr_vault"), original)
            picker.set_input_files(path)
            self.submit(page, "new-password", button=reset)
            expect(page.get_by_text("No accounts yet")).to_be_visible()
            self.assertNotEqual(page.evaluate("localStorage.kr_vault"), original)

    def test_unreadable_vault_resets_with_recovery_file(self):
        with sync_playwright() as playwright:
            page = self.open_context(playwright).new_page()
            page.goto(self.url)
            self.unlock(page)
            page.evaluate("localStorage.kr_vault = '{malformed'")
            page.reload()
            self.submit(page, "new-password")
            expect(page.get_by_role("alert")).to_contain_text("unreadable")
            reset = "Download recovery or verify and reset"
            with page.expect_download() as recovery:
                self.submit(page, "new-password", button=reset)
            path = recovery.value.path()
            self.assertEqual(page.evaluate("localStorage.kr_vault"), "{malformed")
            page.get_by_label("Downloaded recovery file").set_input_files(path)
            self.submit(page, "new-password", button=reset)
            expect(page.get_by_text("No accounts yet")).to_be_visible()
            self.assertNotEqual(page.evaluate("localStorage.kr_vault"), "{malformed")

    def test_edit_secret_retains_provisioned_settings(self):
        with sync_playwright() as playwright:
            page = self.open_context(playwright).new_page()
            page.goto(self.url)
            self.unlock(page)
            page.get_by_title("Add account").click()
            secret = page.get_by_placeholder("JBSW Y3DP EHPK 3PXP")
            secret.fill("otpauth://totp/Example:alice?secret=JBSWY3DPEHPK3PXP&algorithm=SHA512&digits=8&period=60")
            page.get_by_role("button", name="Add to vault").click()
            expect(page.get_by_text("Example added", exact=True)).to_be_visible()
            page.get_by_title("More").click()
            page.get_by_role("button", name="Edit secret").click()
            secret.fill("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ")
            page.get_by_role("button", name="Save changes").click()
            expect(page.get_by_text("Example updated", exact=True)).to_be_visible()
            page.reload()
            self.unlock(page)
            page.get_by_title("More").click()
            page.get_by_role("button", name="Edit secret").click()
            expect(page.get_by_text("SHA512 · 8 digits · 60s")).to_be_visible()

    def test_replacement_provisioning_resets_otp_defaults(self):
        with sync_playwright() as playwright:
            page = self.open_context(playwright).new_page()
            page.goto(self.url)
            self.unlock(page)
            page.get_by_title("Add account").click()
            secret = page.get_by_placeholder("JBSW Y3DP EHPK 3PXP")
            secret.fill("otpauth://totp/Example:alice?secret=JBSWY3DPEHPK3PXP&algorithm=SHA512&digits=8&period=60")
            page.get_by_role("button", name="Add to vault").click()
            expect(page.get_by_text("Example added", exact=True)).to_be_visible()
            page.get_by_title("More").click()
            page.get_by_role("button", name="Edit secret").click()
            secret.fill("otpauth://totp/Example:alice?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ")
            page.get_by_role("button", name="Save changes").click()
            expect(page.get_by_text("Example updated", exact=True)).to_be_visible()
            page.get_by_title("More").click()
            page.get_by_role("button", name="Edit secret").click()
            expect(page.get_by_text("SHA1 · 6 digits · 30s")).to_be_visible()

    def test_google_authenticator_import_appends_batches_without_duplicates(self):
        uris = Path("test/fixtures/interop/google-authenticator.txt").read_text().splitlines()
        with sync_playwright() as playwright:
            page = self.open_context(playwright).new_page()
            page.goto(self.url)
            self.unlock(page)
            for uri, message, confirmation in [
                (uris[0], "Imported 1 accounts", "QR 1 of 2"),
                (uris[1], "Imported 1 accounts", "QR 2 of 2"),
                (uris[0], "These accounts are already in the vault", "QR 1 of 2"),
            ]:
                page.get_by_title("Add account").click()
                page.get_by_placeholder("JBSW Y3DP EHPK 3PXP").fill(uri)

                page.get_by_role("button", name="Add to vault").click()
                self.confirm(page, confirmation)
                expect(page.get_by_text(message, exact=True)).to_be_visible()
            page.reload()
            self.unlock(page)
            expect(page.get_by_text("Example", exact=True)).to_have_count(1)
            expect(page.get_by_text("Other", exact=True)).to_have_count(1)

    def test_partial_legacy_vault_can_open_and_original_can_be_selectively_imported(self):
        with sync_playwright() as playwright:
            page = self.open_context(playwright).new_page()
            page.goto(self.url)
            original, salt = page.evaluate("""async () => {
                const salt = crypto.getRandomValues(new Uint8Array(16));
                const iv = crypto.getRandomValues(new Uint8Array(12));
                const key = await deriveKey(await passwordKey('fixture-password'), salt, LEGACY_ITER);
                const clear = { accounts: [
                    { id: 'valid', issuer: 'Recovered', seed: 'JBSWY3DPEHPK3PXP' },
                    { id: 'invalid', issuer: 'Broken', seed: 'invalid!' },
                ] };
                const text = new TextEncoder().encode(JSON.stringify(clear));
                const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, text);
                const vault = b64enc(new Uint8Array([...iv, ...new Uint8Array(sealed)]));
                localStorage.kr_vault = vault;
                localStorage.kr_salt = b64enc(salt);
                return [vault, b64enc(salt)];
            }""")
            page.reload()
            self.submit(page, "fixture-password")
            expect(page.get_by_role("status")).to_contain_text("1 accounts with invalid secrets were skipped")
            expect(page.get_by_text("Recovered", exact=True)).to_be_visible()
            with page.expect_download() as recovery:
                page.get_by_role("button", name="Download original vault").click()
            payload = recovery.value.path().read_bytes()
            self.assertEqual(json.loads(payload), {
                "format": "keyring-local-recovery", "version": 1, "vault": original, "salt": salt,
            })
            self.assertEqual(page.evaluate("localStorage.kr_vault"), original)
            destination = self.open_context(playwright).new_page()
            destination.goto(self.url)
            self.unlock(destination)
            self.import_file(destination, payload)
            dialog = destination.get_by_role("dialog", name="Selective recovery")
            expect(dialog).to_contain_text("1 accounts with invalid secrets were skipped")
            dialog.get_by_label("Recovered —").check()
            dialog.get_by_role("button", name="Import selected entries").click()
            self.confirm(destination)
            expect(destination.get_by_text("Recovered", exact=True)).to_be_visible()

    def test_oversized_open_vault_paginates_accounts_and_recovery_codes(self):
        with sync_playwright() as playwright:
            page = self.open_context(playwright).new_page()
            page.goto(self.url)
            page.evaluate("""async () => {
                const params = await newVaultKey(await passwordKey('fixture-password'));
                const data = {
                    accounts: Array.from({ length: 26 }, (_, i) => ({
                        id: String(i), issuer: 'Example ' + i, seed: 'JBSWY3DPEHPK3PXP',
                    })),
                    backups: [{ id: 'backup', issuer: 'Recovery set',
                        codes: Array.from({ length: 101 }, (_, i) => 'code-' + i), used: [25] }],
                };
                localStorage.kr_vault = JSON.stringify(await sealVault(data, params));
            }""")
            page.reload()
            self.unlock(page)
            expect(page.get_by_role("status")).to_contain_text("read-only mode")
            expect(page.locator(".acc-row")).to_have_count(25)
            page.get_by_role("group", name="Accounts pages").get_by_role("button", name="Next page").click()
            expect(page.get_by_text("Example 25", exact=True)).to_be_visible()
            expect(page.locator(".acc-row")).to_have_count(1)
            page.locator("button").filter(has_text="Backup codes").click()
            expect(page.get_by_role("button", name="code-24", exact=True)).to_be_visible()
            expect(page.get_by_role("button", name="code-25", exact=True)).to_have_count(0)
            page.get_by_role("group", name="Recovery set recovery codes pages").get_by_role("button", name="Next page").click()
            expect(page.get_by_role("button", name="code-25", exact=True)).to_be_disabled()

    def test_oversized_export_can_restore_selected_accounts(self):
        with sync_playwright() as playwright:
            page = self.open_context(playwright).new_page()
            page.goto(self.url)
            self.unlock(page)
            payload = page.evaluate("""async () => {
                const params = await newVaultKey(await passwordKey('fixture-password'));
                const accounts = Array.from({ length: 501 }, (_, index) => ({
                    id: String(index), issuer: 'Recovery ' + index, account: 'alice',
                    seed: 'JBSWY3DPEHPK3PXP',
                }));
                const backups = [{ id: 'backup', issuer: 'Recovery set',
                    codes: Array.from({ length: 101 }, (_, i) => 'code-' + i), used: [100] }];
                return buildExport({ accounts, backups }, params);
            }""")
            self.import_file(page, payload.encode())
            dialog = page.get_by_role("dialog", name="Selective recovery")
            expect(dialog).to_be_visible()
            accounts = dialog.get_by_role("group", name="Accounts")
            for _ in range(20):
                accounts.get_by_role("button", name="Next page").click()
            accounts.get_by_label("Recovery 500 alice", exact=True).check()
            accounts.get_by_role("button", name="Previous page").click()
            accounts.get_by_role("button", name="Next page").click()
            expect(accounts.get_by_label("Recovery 500 alice", exact=True)).to_be_checked()
            dialog.get_by_text("Recovery set — select individual codes").click()
            codes = dialog.get_by_role("group", name="Recovery set codes")
            expect(codes.get_by_role("checkbox")).to_have_count(25)
            for _ in range(4):
                codes.get_by_role("button", name="Next page").click()
            dialog.get_by_label("code-100 (used)", exact=True).check()
            dialog.get_by_role("button", name="Import selected entries").click()
            self.confirm(page)
            expect(dialog).to_have_count(0)
            expect(page.get_by_text("Recovery 500", exact=True)).to_be_visible()
            expect(page.get_by_text("Recovery 0", exact=True)).to_have_count(0)
            until(page, """async () => {
                const opened = await openVault(localStorage.kr_vault, await passwordKey('fixture-password'));
                return opened.data.backups[0]?.codes.join() === 'code-100' &&
                    opened.data.backups[0]?.used.join() === '0';
            }""")

    def test_backup_verification_matches_and_detects_changes_without_writing(self):
        with sync_playwright() as playwright:
            page = self.open_context(playwright).new_page()
            page.goto(self.url)
            self.unlock(page)
            original = page.evaluate("localStorage.kr_vault")
            verified = None
            for accounts, password, result in [
                ([], "fixture-old-password", "Backup matches the open vault."),
                ([{"id": "other", "issuer": "Other", "seed": "JBSWY3DPEHPK3PXP"}], "fixture-password",
                 "Backup opened, but differs from the open vault."),
            ]:
                payload = page.evaluate("""async ({ accounts, password }) => {
                    const params = await newVaultKey(await passwordKey(password));
                    return buildExport({ accounts, backups: [] }, params);
                }""", {"accounts": accounts, "password": password})
                page.get_by_role("button", name="C", exact=True).click()
                with page.expect_file_chooser() as chooser:
                    page.get_by_role("button", name="Verify backup").click()
                chooser.value.set_files({"name": "backup.json", "mimeType": "application/json",
                                         "buffer": payload.encode()})
                if password != "fixture-password":
                    prompt = page.get_by_role("dialog", name="Verify backup")
                    prompt.get_by_label("Export password").fill(password)
                    prompt.get_by_role("button", name="Unlock export").click()
                expect(page.get_by_role("status")).to_contain_text(result)
                self.assertEqual(page.evaluate("localStorage.kr_vault"), original)
                self.assertIsNone(page.evaluate("localStorage.getItem('kr_last_export')"))
                marker = page.evaluate("JSON.parse(localStorage.kr_last_verified_backup)")
                if verified is None:
                    self.assertEqual(marker["fingerprint"], page.evaluate("vaultFingerprint(localStorage.kr_vault)"))
                    verified = marker
                else:
                    self.assertEqual(marker, verified)
                expect(page.get_by_text("No accounts yet")).to_be_visible()

    def test_oversized_plaintext_warns_password_protection_is_inactive(self):
        with sync_playwright() as playwright:
            page = self.open_context(playwright).new_page()
            page.add_init_script("""localStorage.kr_accounts = JSON.stringify(
                Array.from({ length: 501 }, (_, i) => ({
                    id: String(i), issuer: 'Legacy', seed: 'JBSWY3DPEHPK3PXP',
                }))
            );""")
            page.goto(self.url)
            self.submit(page, "fixture-password")
            expect(page.get_by_role("status")).to_contain_text("Legacy data is still plaintext.")
            self.assertIsNone(page.evaluate("localStorage.getItem('kr_vault')"))

    def test_offline_reload_unlocks_saved_vault(self):
        with sync_playwright() as playwright:
            context = self.open_context(playwright)
            page = context.new_page()
            page.goto(self.url)
            self.unlock(page)
            page.get_by_title("Add account").click()
            page.get_by_placeholder("JBSW Y3DP EHPK 3PXP").fill(
                "otpauth://totp/Offline:alice?secret=JBSWY3DPEHPK3PXP"
            )
            page.get_by_role("button", name="Add to vault").click()
            expect(page.get_by_text("Offline added", exact=True)).to_be_visible()
            page.evaluate("navigator.serviceWorker.ready.then(() => true)")
            context.set_offline(True)
            page.reload()
            self.unlock(page)
            expect(page.get_by_title("Tap to copy")).to_have_text(re.compile(r"\d{3} \d{3}"))

    def test_backup_reminder_and_persistent_storage(self):
        with sync_playwright() as playwright:
            page = self.open_context(playwright).new_page()
            page.add_init_script("navigator.storage.persist = async () => true")
            page.goto(self.url)
            self.unlock(page)
            reminder = page.get_by_role("button", name="Download backup")
            expect(page.get_by_text("Persistent storage granted.", exact=False)).to_be_visible()
            with page.expect_download() as download:
                reminder.click()
            expect(reminder).to_be_visible()
            self.assertIsNone(page.evaluate("localStorage.getItem('kr_last_verified_backup')"))
            page.reload()
            self.unlock(page)
            expect(reminder).to_be_visible()
            page.get_by_role("button", name="C", exact=True).click()
            with page.expect_file_chooser() as chooser:
                page.get_by_role("button", name="Verify backup").click()
            chooser.value.set_files(download.value.path())
            expect(reminder).to_have_count(0)
            page.reload()
            self.unlock(page)
            expect(reminder).to_have_count(0)
            page.evaluate("""() => {
                const marker = JSON.parse(localStorage.kr_last_verified_backup);
                marker.at = Date.now() - 8 * 24 * 60 * 60 * 1000;
                localStorage.kr_last_verified_backup = JSON.stringify(marker);
            }""")
            page.reload()
            self.unlock(page)
            expect(reminder).to_be_visible()

    def test_self_hosted_demo_exit_returns_to_real_unlock(self):
        with sync_playwright() as playwright:
            page = self.open_context(playwright).new_page()
            page.goto(self.url + "?demo=1")
            page.locator("header").get_by_role("button", name="G", exact=True).click()
            page.get_by_role("button", name="Exit demo").click()
            expect(page.get_by_role("heading", name="Unlock Keyring")).to_be_visible()
            self.assertEqual(page.url, self.url)
            self.unlock(page)
            self.assertTrue(page.evaluate("Boolean(localStorage.kr_vault)"))

    def test_worker_rebuild_replaces_cache_and_serves_new_shell(self):
        root = Path.cwd()
        with TemporaryDirectory() as directory, sync_playwright() as playwright:
            build = Path(directory)
            shutil.copytree(root / "public", build / "public")
            shutil.copytree(root / "scripts", build / "scripts")
            shutil.copy(root / "nginx.conf", build)
            (build / "node_modules").symlink_to(root / "node_modules", target_is_directory=True)
            command = ["node", "scripts/build.mjs", "--pages"]
            subprocess.run(command, cwd=build, check=True)
            with ThreadingHTTPServer(("127.0.0.1", 0), partial(RebuildRequestHandler, directory=build / "dist")) as server:
                Thread(target=server.serve_forever, daemon=True).start()
                try:
                    url = f"http://127.0.0.1:{server.server_port}/keyring/"
                    context = self.open_context(playwright)
                    page = context.new_page()
                    page.goto(url)
                    expect(page.get_by_title("Add account")).to_be_visible()
                    expect(page.get_by_title("Add account")).to_be_disabled()
                    expect(page.get_by_role("status")).to_contain_text("Demo vault uses sample data only")
                    expect(page.locator('input[type="file"]')).to_have_count(0)
                    expect(page.get_by_role("heading", name="Unlock Keyring")).to_have_count(0)
                    page.locator("header").get_by_role("button", name="G", exact=True).click()
                    page.get_by_role("button", name="Restart demo").click()
                    expect(page.get_by_title("Add account")).to_be_visible()
                    expect(page.get_by_title("Add account")).to_be_disabled()
                    expect(page.get_by_role("status")).to_contain_text("Demo vault uses sample data only")
                    expect(page.locator('input[type="file"]')).to_have_count(0)
                    expect(page.get_by_role("heading", name="Unlock Keyring")).to_have_count(0)
                    page.evaluate("navigator.serviceWorker.ready.then(() => true)")
                    page.reload()
                    page.wait_for_function("navigator.serviceWorker.controller !== null")
                    old_cache, = page.evaluate("caches.keys()")
                    shell = build / "public/keyring/index.html"
                    shell.write_text(shell.read_text().replace("</head>", '<meta name="rebuild" content="second" /></head>'))
                    subprocess.run(command, cwd=build, check=True)
                    page.evaluate("""async () => {
                        const worker = await navigator.serviceWorker.ready;
                        await worker.update();
                    }""")
                    until(page, "async () => !!(await navigator.serviceWorker.getRegistration()).waiting")
                    # The waiting worker must be offered, and activate only on request.
                    page.get_by_role("button", name="Update ready").click()
                    expect(page.locator('meta[name="rebuild"]')).to_have_attribute("content", "second")
                    until(page, "async () => !(await navigator.serviceWorker.getRegistration()).waiting")
                    for current in context.pages:
                        current.close()
                    # Wait for the waiting worker to take over from a page outside its
                    # scope; navigating into scope first can race and serve the old shell.
                    page = context.new_page()
                    page.goto(url.removesuffix("keyring/"))
                    until(page, "async () => { const worker = await navigator.serviceWorker.getRegistration('./keyring/'); return !worker.waiting && worker.active?.state === 'activated'; }")
                    until(page, "async (old) => { const keys = await caches.keys(); return keys.length === 1 && keys[0] !== old; }", old_cache)
                    page.goto(url)
                    context.set_offline(True)
                    self.assertTrue(page.reload().from_service_worker)
                    expect(page.locator('meta[name="rebuild"]')).to_have_attribute("content", "second")
                finally:
                    server.shutdown()


if __name__ == "__main__":
    unittest.main()
