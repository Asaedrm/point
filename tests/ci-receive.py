"""Offline contract of the forced SSH command. Never starts Docker or a service."""
import base64
import io
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "deploy/ci"))
import receive as receiver
import preflight
REV = "a" * 40
API = "sha256:" + "1" * 64
WEB = "sha256:" + "2" * 64


def upload(version="1.2.3", data=b"bundle"):
    raw = f"untrusted comment: mock\nsig\ntrusted comment: file:app\tversion:{version}\nend\n"
    return io.BytesIO(base64.b64encode(raw.encode()) + b"\n" + data)


class ReceiverTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name)
        self.config = self.base / "config"
        self.current = self.base / "current.json"
        self.public = self.base / "updates"
        self.latest = self.public / "latest.json"
        self.allow = self.config / "allow-init"
        self.db = self.base / "sqlite/point.sqlite"
        self.backups = self.base / "backups"
        for path in (self.public, self.config, self.base / "sqlite", self.base / "backups"):
            path.mkdir()
        # Keep the results independent of disk pressure on the test runner.
        usage = patch.object(receiver.shutil, "disk_usage")
        free = usage.start().return_value
        free.total, free.free = 10**10, 9 * 10**9
        self.addCleanup(usage.stop)

    @patch.object(preflight, "latest")
    def test_only_promote_the_version_previously_staged_for_this_revision(self, latest):
        production = {"version": "0.3.0"}
        staged = {"version": "0.4.0", "revision": REV}
        latest.side_effect = lambda channel: production if channel == "production" else staged
        preflight.check("production", "0.4.0", REV)
        preflight.check("staging", "0.4.1", REV)
        for channel, version, revision in [
            ("production", "0.4.0", "b" * 40), ("production", "0.5.0", REV),
            ("production", "0.3.0", REV), ("staging", "0.4.0", REV),
        ]:
            with self.assertRaises(ValueError):
                preflight.check(channel, version, revision)

    def test_authorized_key_is_limited_to_scope_channel_and_exact_arguments(self):
        services = f"services staging {REV} {API} {WEB}"
        desktop = f"desktop production {REV} 1.2.3"
        self.assertEqual(receiver.parse("staging", "services", services), (REV, API, WEB))
        self.assertEqual(receiver.parse("production", "desktop", desktop), (REV, "1.2.3"))
        for request in (desktop, services.replace("staging", "production"), services + "\n",
                        services + " extra", services.replace(REV, REV[:-1]),
                        services.replace(WEB, "latest"), services.replace(API, API[:-1])):
            with self.subTest(request=request), self.assertRaises(ValueError):
                receiver.parse("staging", "services", request)
        for version in ("", "1", "01.0.0", "1.2.3-rc.1", "1.2.3/", "1.2.3\n", "1.2.3;"):
            with self.subTest(version=version), self.assertRaises(ValueError):
                receiver.parse("production", "desktop", f"desktop production {REV} {version}")

    def publish(self, stream, version="1.2.3", channel="staging"):
        receiver.desktop(channel, self.base, self.config, REV, version, stream)

    @patch.object(receiver, "services")
    def test_locked_environment_rejects_a_second_deploy(self, services):
        channel = self.base / "staging"
        channel.mkdir()
        with patch.object(receiver, "Path", return_value=self.base), patch.object(receiver, "os") as env:
            env.environ = {"SSH_ORIGINAL_COMMAND": f"services staging {REV} {API} {WEB}"}
            with (channel / "deploy.lock").open("a") as lock:
                receiver.fcntl.flock(lock, receiver.fcntl.LOCK_EX | receiver.fcntl.LOCK_NB)
                with self.assertRaises(BlockingIOError):
                    receiver.main("staging", "services")
            services.assert_not_called()
            receiver.main("staging", "services")
            services.assert_called_once_with("staging", channel, channel, REV, API, WEB)

    @patch.object(receiver, "subprocess")
    def test_publish_verifies_before_switching_both_platforms(self, process):
        self.current.write_text(json.dumps({"revision": REV}))
        self.latest.write_text('{"version":"1.2.9"}')
        stream = upload("1.2.10")
        signature = stream.getvalue().split(b"\n")[0]

        def verify(command, *, check):
            self.assertTrue(check)
            self.assertEqual(command[0], "minisign")
            self.assertIn("-V", command)
            self.assertEqual(command[command.index("-p") + 1], self.config / "updater.pub")
            self.assertEqual(command[command.index("-x") + 1].read_bytes(), base64.b64decode(signature))
            self.assertEqual(command[command.index("-m") + 1].read_bytes(), b"bundle")
            self.assertEqual(json.loads(self.latest.read_text())["version"], "1.2.9")

        process.run.side_effect = verify
        self.publish(stream, "1.2.10", "production")
        process.run.assert_called_once()
        item = {"url": "https://app.cobrario.com/desktop/production/1.2.10/Cobrario.app.tar.gz",
                "signature": signature.decode()}
        manifest = json.loads(self.latest.read_text())
        self.assertEqual(manifest["platforms"], {"darwin-aarch64": item, "darwin-x86_64": item})
        self.assertEqual((manifest["version"], manifest["revision"]), ("1.2.10", REV))
        archive = self.public / "1.2.10" / receiver.ARCHIVE
        self.assertEqual(archive.read_bytes(), b"bundle")
        for path in (archive, self.latest):
            self.assertEqual(path.stat().st_mode & 0o777, 0o644)

    @patch.object(receiver, "subprocess")
    def test_native_packages_must_all_verify_before_switch(self, process):
        self.current.write_text(json.dumps({"revision": REV}))
        previous = '{"version":"1.2.2"}'
        self.latest.write_text(previous)
        def frame(data, version="1.2.3"):
            return str(len(data)).encode() + b"\n" + upload(version, data).getvalue()
        prefix = b"cobrario-macos-v2\n" + frame(b"universal") + frame(b"arm")
        stream = prefix + frame(b"intel")
        for bad in [stream[:-1], stream + b"x", prefix + frame(b"intel", "2.0.1"),
                    prefix + b"999999999\n", prefix + b"-1\n"]:
            with self.assertRaises(ValueError):
                self.publish(io.BytesIO(bad))
            self.assertEqual(self.latest.read_text(), previous)
            self.assertFalse((self.public / "1.2.3").exists())
        with self.assertRaises(ValueError):
            self.publish(io.BytesIO(stream), channel="production")
        process.run.side_effect = [None, None, subprocess.CalledProcessError(1, "minisign")]
        with self.assertRaises(subprocess.CalledProcessError):
            self.publish(io.BytesIO(stream))
        self.assertEqual(self.latest.read_text(), previous)
        self.assertFalse((self.public / "1.2.3").exists())
        process.run.reset_mock()
        process.run.side_effect = None
        self.publish(io.BytesIO(stream))
        self.assertEqual(process.run.call_count, 3)
        actual = json.loads(self.latest.read_text())
        self.assertEqual(set(actual["native"]), {"darwin-aarch64", "darwin-x86_64"})
        for arch, value in (("darwin-aarch64", b"arm"), ("darwin-x86_64", b"intel")):
            folder = self.public / "1.2.3"
            self.assertEqual((folder / arch / receiver.ARCHIVE).read_bytes(), value)
            self.assertTrue(actual["native"][arch]["url"].endswith(f"/1.2.3/{arch}/{receiver.ARCHIVE}"))
            self.assertTrue(actual["platforms"][arch]["url"].endswith("/1.2.3/" + receiver.ARCHIVE))
            self.assertEqual((folder / receiver.ARCHIVE).read_bytes(), b"universal")

    @patch.object(receiver, "subprocess")
    def test_wrong_revision_replay_invalid_header_or_size_never_publish(self, process):
        self.current.write_text(json.dumps({"revision": "b" * 40}))
        with self.assertRaises(ValueError):
            self.publish(upload())
        self.current.write_text(json.dumps({"revision": REV}))
        with self.assertRaises(ValueError):
            self.publish(upload("0.3.0"), "0.3.0")
        self.latest.write_text('{"version":"1.2.2"}')
        with patch.object(receiver, "MAX_BYTES", 6):
            for stream in (io.BytesIO(b"!" * 2048 + b"\n"), io.BytesIO(b"!!!\n"),
                           upload("9.9.9"), upload("1.2.3\tversion:1.2.3"),
                           upload(data=b""), upload(data=b"1234567")):
                with self.assertRaises(ValueError):
                    self.publish(stream)
        for version in ("1.2.1", "1.2.2"):
            with self.assertRaises(ValueError):
                self.publish(upload(version), version)
        process.run.assert_not_called()
        process.run.side_effect = subprocess.CalledProcessError(1, "minisign")
        with self.assertRaises(subprocess.CalledProcessError):
            self.publish(upload())
        self.assertEqual(list(self.public.iterdir()), [self.latest])
        self.assertEqual(self.latest.read_text(), '{"version":"1.2.2"}')

    @patch.object(receiver, "subprocess")
    def test_preexisting_archive_is_immutable_even_without_a_manifest(self, process):
        self.current.write_text(json.dumps({"revision": REV}))
        archive = self.public / "1.2.3" / receiver.ARCHIVE
        archive.parent.mkdir()
        archive.write_bytes(b"retained")
        with self.assertRaises(FileExistsError):
            self.publish(upload())
        self.assertFalse(self.latest.exists())
        self.assertEqual(archive.read_bytes(), b"retained")

    @unittest.skipUnless(shutil.which("minisign"), "requires minisign")
    def test_tauri_cli_signature_verifies_on_host(self):
        fixture = (ROOT / "src-tauri/src/updates/tests.rs").read_text()
        key, signature = [re.search(rf'const {name}: &str = "([^"]+)";', fixture)[1].encode()
                          for name in ("PUBLIC", "SIGNED")]
        (self.config / "updater.pub").write_bytes(base64.b64decode(key, validate=True))
        self.current.write_text(json.dumps({"revision": REV}))
        with self.assertRaises(subprocess.CalledProcessError):
            self.publish(io.BytesIO(signature + b"\ncorrupt"))
        self.assertFalse(self.latest.exists())
        self.publish(io.BytesIO(signature + b"\nCobrario updater test"))
        published = json.loads(self.latest.read_text())["platforms"]["darwin-aarch64"]
        self.assertEqual(published["url"],
                         "https://app.staging.cobrario.com/desktop/staging/1.2.3/Cobrario.app.tar.gz")
        self.assertEqual(published["signature"], signature.decode())

    def deploy(self, channel="staging"):
        with patch.dict(os.environ, {}, clear=True), patch.object(sys, "stdin") as stream:
            stream.buffer = io.BytesIO(b"fixture\n" + b"x"*32 + b"\n")
            receiver.services(channel, self.base, self.config, REV, API, WEB)

    @staticmethod
    def labels(channel="staging", revision=REV):
        return json.dumps({"org.opencontainers.image.revision": revision,
                           "com.cobrario.environment": channel}).encode()

    @patch.object(receiver, "subprocess")
    def test_first_boot_uses_only_immutable_environment_images(self, process):
        process.check_output.return_value = self.labels("production")
        self.allow.write_text("production\n")

        def run(cmd, **kwargs):
            if cmd[-1] == "init":
                self.assertFalse(self.allow.exists())
                self.assertEqual(cmd[cmd.index("--network") + 1], "none")
                self.assertIn("POINT_API_DB=/data/point.sqlite", cmd)
                self.db.write_bytes(b"db")

        process.run.side_effect = run
        self.deploy("production")
        self.assertEqual(process.check_output.call_count, 2)
        up = process.run.call_args
        self.assertIn("cobrario-production", up.args[0])
        self.assertIn("--wait", up.args[0])
        self.assertIn("--no-build", up.args[0])
        self.assertTrue(up.kwargs["check"])
        env = up.kwargs["env"]
        self.assertEqual((env["API_PORT"], env["WEB_PORT"]), ("24303", "28080"))
        for role, digest in (("api", API), ("web", WEB)):
            image = f"ghcr.io/asaedrm/point-production-{role}@{digest}"
            self.assertEqual(env[role.upper() + "_IMAGE"], image)
            registry = process.run.call_args_list[0]
            directory = registry.args[0][2]
            self.assertFalse(Path(directory).exists())
            self.assertEqual(registry.args[0][-1], "--password-stdin")
            self.assertNotIn("x"*32, str(registry.args))
            self.assertEqual(registry.kwargs["input"], b"x"*32 + b"\n")
            process.run.assert_any_call(["docker", "--config", directory, "pull", "--quiet", image], check=True)
        self.assertEqual(json.loads(self.current.read_text()), {"revision": REV, "api": API, "web": WEB})
        self.assertFalse((self.base / "previous.json").exists())
        self.assertEqual(self.current.stat().st_mode & 0o777, 0o600)

    @patch.object(receiver, "subprocess")
    def test_missing_db_needs_unused_authorization_and_no_prior_state(self, process):
        process.check_output.return_value = self.labels()
        with self.assertRaises(ValueError):
            self.deploy()
        self.allow.write_text("staging\n")
        for path in (self.base / "previous.json", self.current, self.backups / "old.cms",
                     self.db.with_name("point.sqlite-wal"), self.db):
            path.touch()
            with self.subTest(path=path), self.assertRaises(ValueError):
                self.deploy()
            path.unlink()
        self.db.symlink_to(self.base / "no-such-file")
        with self.assertRaises(ValueError):
            self.deploy()
        self.db.unlink()
        self.assertTrue(self.allow.exists())
        # A failed init consumes the grant and cannot be retried remotely.
        for _ in range(2):
            with self.assertRaises(ValueError):
                self.deploy()
        self.assertFalse(self.allow.exists())
        self.assertEqual(sum("init" in c.args[0] for c in process.run.call_args_list), 1)
        self.assertFalse(any("up" in c.args[0] for c in process.run.call_args_list))

    @patch.object(receiver, "subprocess")
    def test_mismatched_labels_or_missing_database_stop_replacement(self, process):
        for labels in (self.labels("production"), self.labels(revision="b" * 40)):
            process.check_output.side_effect = [self.labels(), labels]
            with self.assertRaises(ValueError):
                self.deploy()
        self.assertFalse(self.current.exists())
        self.current.write_text('{"revision":"old"}')
        process.check_output.side_effect = [self.labels(), self.labels()]
        with self.assertRaises(ValueError):
            self.deploy()
        self.assertFalse(any("up" in call.args[0] for call in process.run.call_args_list))
        self.assertEqual(self.current.read_text(), '{"revision":"old"}')

    @patch.object(receiver, "subprocess")
    def test_backup_precedes_replacement_and_state_advances_only_on_health(self, process):
        (self.base / "sqlite/point.sqlite").write_bytes(b"db")
        self.current.write_text('{"revision":"old"}')
        process.check_output.return_value = self.labels()

        def run(cmd, *, check, env=None, stdin=None, **options):
            self.assertTrue(check)
            if "exec" in cmd:
                (self.base / "sqlite" / Path(cmd[-1]).name).write_bytes(b"snapshot")
            if "verify" in cmd:
                self.assertIn("none", cmd)
                self.assertTrue(cmd[cmd.index("--mount") + 1].endswith(",target=/data/point.sqlite,readonly"))
            if "-encrypt" in cmd:
                self.assertEqual(stdin.read(), b"snapshot")
                cmd[cmd.index("-out") + 1].write_bytes(b"encrypted")
            if "up" in cmd:
                self.assertTrue(list((self.base / "backups").glob("*.cms")))
                self.assertEqual((env["API_PORT"], env["WEB_PORT"]), ("14303", "18080"))
            if fail and fail in cmd:
                raise subprocess.CalledProcessError(1, cmd)

        process.run.side_effect = run
        for fail in ("x509", "exec", "verify", "-encrypt", "-cmsout", "up"):
            with self.assertRaises(subprocess.CalledProcessError):
                self.deploy()
            self.assertEqual(self.current.read_text(), '{"revision":"old"}')
            self.assertFalse((self.base / "previous.json").exists())
            self.assertFalse(list((self.base / "sqlite").glob("before-*")))
            self.assertFalse(list((self.base / "backups").glob("*.partial")))
            if fail != "up":
                self.assertFalse(list((self.base / "backups").glob("*.cms")))
        fail = None
        self.deploy()
        self.assertEqual(json.loads((self.base / "previous.json").read_text()), {"revision": "old"})
        self.assertEqual(json.loads(self.current.read_text())["revision"], REV)
        self.deploy()
        self.assertEqual(json.loads((self.base / "previous.json").read_text()), {"revision": "old"})

    def job(self, task):
        command, env = receiver.compose("staging", self.config, API, WEB)
        receiver.backup(self.base, self.config, command, env, task)

    @patch.object(receiver, "subprocess")
    def test_local_jobs_cannot_be_requested_by_ssh_or_consume_init(self, process):
        self.allow.write_text("staging\n")
        for job in ("scheduled", "check"):
            with patch.dict(os.environ, {"SSH_ORIGINAL_COMMAND": job}), self.assertRaises(ValueError):
                receiver.main("staging", job)
            with self.assertRaises(ValueError):
                self.job(job)
        self.assertTrue(self.allow.exists())
        process.run.assert_not_called()

    @patch.object(receiver, "subprocess")
    def test_preserve_prior_files_and_stop_before_running_low_on_space(self, process):
        self.db.write_bytes(b"db")
        timestamp = receiver.time.time_ns()
        for path in (self.backups / f"scheduled-{timestamp}.partial",
                     self.backups / f"scheduled-{timestamp}.cms",
                     self.backups / f"scheduled-{timestamp}.json",
                     self.db.parent / f"scheduled-{timestamp}.sqlite"):
            path.write_bytes(b"protected")
            with patch.object(receiver.time, "time_ns", return_value=timestamp), self.assertRaises(ValueError):
                self.job("scheduled")
            self.assertEqual(path.read_bytes(), b"protected")
            path.unlink()
        receiver.shutil.disk_usage.return_value.free = 0
        with self.assertRaisesRegex(ValueError, "espacio"):
            self.job("before")
        self.assertFalse(any("exec" in c.args[0] for c in process.run.call_args_list))

    @patch.object(receiver, "subprocess")
    def test_health_fails_on_stale_future_missing_or_damaged_latest_copy(self, process):
        self.db.write_bytes(b"db")
        now = receiver.time.time_ns()
        for timestamp in (now - receiver.MAX_AGE_NS - 1, now):
            path = self.backups / f"scheduled-{timestamp}.cms"
            path.write_bytes(b"archive")
            with self.assertRaises(ValueError):
                self.job("check")
            receiver.write_json(path.with_suffix(".json"), {
                "channel": "staging", "name": path.name, "bytes": 7, "sha256": receiver.checksum(path),
                "sqlite_sha256": "0" * 64
            })
            if timestamp < now:
                with self.assertRaises(ValueError):
                    self.job("check")
        self.job("check")
        for name in (f"before-{now}.sqlite", f"scheduled-{now}.sqlite-journal", ".point-backup-temp"):
            orphan = self.db.parent / name
            orphan.write_bytes(b"plaintext")
            with self.assertRaisesRegex(ValueError, "sin cifrar"):
                self.job("check")
            self.assertEqual(orphan.read_bytes(), b"plaintext")
            orphan.unlink()
        with patch.object(receiver.time, "time_ns", return_value=now - 1), self.assertRaises(ValueError):
            self.job("check")
        path.write_bytes(b"tamper!")
        with self.assertRaises(ValueError):
            self.job("check")

    @unittest.skipUnless(shutil.which("openssl") and
                         subprocess.check_output(["openssl", "version"]).startswith(b"OpenSSL 3"),
                         "requires OpenSSL 3")
    def test_cms_round_trip_and_isolated_recovery_with_ephemeral_key(self):
        key = self.config / "ephemeral.key"
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes",
                        "-days", "14", "-subj", "/CN=fixture", "-keyout", key,
                        "-out", self.config / "recipient.pem"], stderr=subprocess.DEVNULL, check=True)
        key.chmod(0o600)
        with sqlite3.connect(str(self.db)) as db:
            db.execute("CREATE TABLE fixture AS SELECT 123 AS id")
        db.close()
        real = subprocess.run

        def run(cmd, **opts):
            if cmd[0] == "docker":
                if "exec" in cmd:
                    shutil.copyfile(self.db, self.db.parent / Path(cmd[-1]).name)
                return
            if cmd[-1] == "verify":
                restored = Path(opts["env"]["POINT_API_DB"])
                self.assertNotEqual(restored, self.db)
                self.assertEqual(restored.read_bytes(), self.db.read_bytes())
                paths.append(restored)
                return
            return real(cmd, **opts)

        paths = []
        with patch.object(receiver.subprocess, "run", side_effect=run):
            self.job("scheduled")
            self.job("check")
            archive, = self.backups.glob("*.cms")
            with self.assertRaises(ValueError):
                receiver.restore_check("production", archive, key, self.db)
            receiver.restore_check("staging", archive, key, self.db)
            self.assertEqual(len(paths), 1)
            self.assertFalse(paths[0].exists())
            archive.write_bytes(b"damaged")
            with self.assertRaises(ValueError):
                receiver.restore_check("staging", archive, key, self.db)
            self.assertEqual(len(paths), 1)


class PilotJobsTest(unittest.TestCase):
    """Run only against a disposable directory. Replace host, network and GNU-specific commands."""
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name)
        self.data = self.base / "data"
        self.archives = self.base / "archives"
        self.data.mkdir()
        self.archives.mkdir()
        (self.base / "recipient.pem").write_bytes(b"fixture")
        (self.data / "point.sqlite").write_bytes(b"db")
        self.path = self.archives / "pilot-20260101T000000Z.cms"

    def job(self, name, success=True, fail="none", now=1767225601):
        script = (ROOT / "deploy/staging/ops" / (name + ".sh")).read_text()
        script = script.replace("/var/lib/cobrario-staging", '"$TEST_BASE"')
        script = script.replace("/data/point-staging/sqlite", '"$TEST_BASE/data"')
        fixture = r"""
        curl() { echo 200; }
        logger() { :; }
        flock() { :; }
        sync() { :; }
        stat() { if [[ $3 == *.part ]]; then echo 10; else echo 2; fi; }
        df() { echo header; echo "test 1234567 234567 1000000 19% /"; }
        ln() { command ln "$2" "$3"; }
        date() {
          case "$2" in -d) echo 1767225600 ;; +%s) echo "$TEST_TIME" ;; *) echo 20260101T000000Z ;; esac
        }
        docker() {
          case "$1" in
            inspect) echo healthy ;;
            stats) echo 2.00% ;;
            exec) printf snapshot > "$data/${5##*/}"; [[ $TEST_FAIL != backup ]] ;;
            *) return 1 ;;
          esac
        }
        openssl() {
          if [[ $1 == x509 ]]; then [[ $TEST_FAIL != cert ]]; return; fi
          if [[ $2 == -cmsout ]]; then [[ $TEST_FAIL != damaged ]]; return; fi
          [[ $1 == cms && $2 == -encrypt ]] || return 1
          printf ciphertext > "${10}"
          [[ $TEST_FAIL != cms ]]
        }
        """
        result = subprocess.run(["bash", "-c", fixture + "\n" + script], cwd=self.base,
                                env={"PATH": "/usr/bin:/bin:/sbin", "TEST_BASE": str(self.base),
                                     "TEST_TIME": str(now), "TEST_FAIL": fail}, capture_output=True)
        self.assertEqual(result.returncode == 0, success, result)

    def test_health_checks_timestamp_checksum_and_certificate(self):
        self.job("health", False)
        self.job("backup")
        self.assertEqual(self.path.read_bytes(), b"ciphertext")
        self.job("health")
        self.job("health", False, fail="cert")
        self.job("health", False, now=1767225599)
        self.job("health", False, now=1767225601 + 27 * 3600)
        self.path.write_bytes(b"corruption")
        self.job("health", False)
        self.job("backup", False)
        self.assertEqual(self.path.read_bytes(), b"corruption")

    def test_failed_jobs_clean_only_their_own_files(self):
        for failure in ("cert", "backup", "cms", "damaged"):
            self.job("backup", False, fail=failure)
            self.assertEqual(list(self.archives.iterdir()), [])
            self.assertEqual(list(self.data.iterdir()), [self.data / "point.sqlite"])
        partial = self.archives / (self.path.name + ".part")
        partial.write_bytes(b"prior")
        self.job("backup", False)
        self.assertEqual(partial.read_bytes(), b"prior")

    def test_rotation_preserves_previous_verified_copy_after_long_outage(self):
        copies = [self.archives / f"pilot-2025010{i}T000000Z.cms" for i in range(1, 5)]
        for copy in copies:
            copy.write_bytes(b"old")
            os.utime(copy, (1, 1))
            if copy != copies[0]:
                copy.with_suffix(".cms.sha256").write_text(f"{receiver.checksum(copy)}  {copy.name}\n")
        copies[-1].write_bytes(b"tampered")
        self.job("backup")
        self.assertEqual([copy.exists() for copy in copies], [True, False, True, True])
        self.assertFalse(copies[1].with_suffix(".cms.sha256").exists())
        self.job("health")


if __name__ == "__main__":
    unittest.main()
