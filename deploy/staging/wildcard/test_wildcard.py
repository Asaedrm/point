"""Offline tests. All child commands and TLS checks are simulated."""
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import wildcard as w


class Wildcard(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parent)
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        paths = dict(ETC=root / "etc", STATE=root / "state", DYNAMIC=root / "dynamic",
                     LEGO=root / "program", ROOT_UID=os.geteuid())
        mock = patch.multiple(w, **paths)
        mock.start()
        self.addCleanup(mock.stop)
        for directory in [w.ETC, w.STATE, w.DYNAMIC]:
            directory.mkdir(mode=0o700)
        self.key = w.ETC / "ionos.key"
        self.key.write_bytes(b"dummy")
        self.key.chmod(0o400)
        self.grant = w.ETC / "approval.json"
        self.grant.write_text(json.dumps({
            "writeOnly": "TXT _acme-challenge.cobrario.com", "providerEvidence": "TEST-01",
            "keySha256": hashlib.sha256(b"dummy").hexdigest(), "acceptTos": True}))
        self.grant.chmod(0o600)
        w.LEGO.touch(mode=0o700)
        self.route = w.DYNAMIC / w.RULE
        guard = patch.object(w.subprocess, "run", side_effect=AssertionError("No ejecutar procesos"))
        guard.start()
        self.addCleanup(guard.stop)

    def test_hosts_tls_and_service(self):
        def routes(host):
            return bool(re.fullmatch(w.HOST, host) and not re.fullmatch(w.EXCLUDED, host))
        for host in ["laveracruzana", "local99", "centro-abcdef12"]:
            self.assertTrue(routes(host + ".cobrario.com"))
        for host in w.RESERVED + ["ab", "a.b", "xn--spoof", "centro-123", "test.", "*", "a"*49]:
            self.assertFalse(routes(host + ".cobrario.com"))
        for host in ["cobrario.com", "local.cobrario.com.attacker.test", "local.cobrario.com:8080"]:
            self.assertFalse(routes(host))
        data = w.config("sample")
        route = data["http"]["routers"]["cobrario-wildcard"]
        self.assertEqual((route["tls"], route["entryPoints"], route["priority"]), ({}, ["https"], 1))
        service = data["http"]["services"][route["service"]]["loadBalancer"]
        self.assertTrue(service["passHostHeader"])
        self.assertEqual(service["servers"], [{"url": "http://" + w.WEB + ":8080"}])
        self.assertEqual(data["tls"]["certificates"][0]["keyFile"],
                         "/traefik/dynamic/cobrario-tls/sample.key")

    def test_permissions_symlinks_and_scope(self):
        self.assertEqual(w.permissions(), self.key)
        with patch.object(w, "ROOT_UID", os.geteuid()+1), self.assertRaises(ValueError):
            w.permissions()
        for item in [self.key, self.grant, w.ETC]:
            before = item.stat().st_mode & 0o777
            item.chmod(0o644)
            with self.assertRaises(ValueError):
                w.permissions()
            item.chmod(before)
        self.grant.write_text(self.grant.read_text().replace("TXT _acme-challenge", "ANY *"))
        with self.assertRaises(ValueError):
            w.permissions()

    def test_rotation_needs_a_new_review_and_rejects_writable_dynamic_path(self):
        self.key.chmod(0o600)
        self.key.write_bytes(b"replaced fixture")
        self.key.chmod(0o400)
        with self.assertRaises(ValueError):
            w.permissions()
        w.DYNAMIC.chmod(0o770)
        with self.assertRaises(ValueError):
            w.checked(w.DYNAMIC, directory=True)
        self.key.unlink()
        self.key.symlink_to(self.grant)
        with self.assertRaises(ValueError):
            w.permissions()

    def test_only_coolify_dynamic_folder_accepts_uid_9999_with_gid_zero_mode_0700(self):
        def metadata(uid=9999, gid=0, mode=0o700, kind=stat.S_IFDIR):
            return patch.object(Path, "lstat", return_value=SimpleNamespace(
                st_uid=uid, st_gid=gid, st_mode=kind | mode, st_nlink=1))

        with metadata():
            self.assertEqual(w.checked(w.DYNAMIC, directory=True), w.DYNAMIC)
            for private in [w.ETC, w.STATE]:
                with self.assertRaises(ValueError):
                    w.checked(private, 0o700, True)
        with metadata(mode=0o400, kind=stat.S_IFREG), self.assertRaises(ValueError):
            w.checked(self.key, 0o400)
        for wrong in [metadata(uid=9998), metadata(gid=9999), metadata(mode=0o750),
                      metadata(mode=0o770), metadata(mode=0o2700)]:
            with wrong, self.assertRaises(ValueError):
                w.checked(w.DYNAMIC, directory=True)

    def test_preauthorization_and_tenant_service_remain_separate(self):
        info = {"Config.Image": "traefik:v3.6", "Config.User": "0",
                "Mounts": [{"Source": str(w.DYNAMIC.parent), "Destination": "/traefik"}],
                "Config.Cmd": ["--providers.file.directory=/traefik/dynamic/", "--entryPoints.https.address=:443"],
                "NetworkSettings.Networks": {"coolify": {}}, "State.Running": True}
        def fake(args):
            if args[1] == "--version":
                return "lego version 5.10.3 linux/amd64"
            return json.dumps(info[args[3][8:-2]])
        with patch.object(w, "run", side_effect=fake):
            w.execute("preflight")
            self.assertFalse(self.route.exists())
            info["Mounts"] = []
            with self.assertRaises(ValueError):
                w.execute("stage")

    def test_staging_never_publishes_and_renewal_rolls_back_safely(self):
        with patch.object(w, "run", return_value="lego version 5.10.3") as process, \
             patch.object(w, "proxy_check"), patch.object(w, "certificate", return_value=(b"one", b"fixture")) as cert:
            w.execute("stage")
            self.assertFalse(self.route.exists())
            args, cwd, env = process.call_args[0][:3]
            self.assertEqual(env["IONOS_API_KEY_FILE"], str(self.key))
            self.assertNotIn("IONOS_API_KEY", env)
            self.assertIn(w.SERVERS["stage"], args)
            self.assertEqual(cwd, w.STATE / "stage")
            w.execute("activate")
            self.assertIn(w.SERVERS["live"], process.call_args[0][0])
            self.assertEqual(w.current(), hashlib.sha256(b"one").hexdigest())
            cert.return_value = b"two", b"fixture"
            w.execute("renew")
            version = w.current()
            self.assertEqual(version, hashlib.sha256(b"two").hexdigest())
            self.assertEqual((w.DYNAMIC / "cobrario-tls" / (version+".key")).stat().st_mode & 0o777, 0o600)
            cert.side_effect = ValueError("TLS inválido")
            with self.assertRaises(ValueError):
                w.execute("renew")
            self.assertEqual(w.current(), version)
            self.grant.unlink()
            w.execute("rollback")
            self.assertFalse(self.route.exists())
            with self.assertRaises(ValueError):
                w.execute("renew")

    def test_foreign_configuration_is_not_replaced(self):
        self.route.write_text("{}")
        self.route.chmod(0o600)
        for op in ["rollback", "activate"]:
            with self.assertRaises(ValueError):
                w.execute(op)
        self.assertEqual(self.route.read_text(), "{}")


if __name__ == "__main__":
    unittest.main()
