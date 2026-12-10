import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
import zipfile

spec = importlib.util.spec_from_file_location("staging", Path(__file__).with_name("deploy-staging.py"))
staging = importlib.util.module_from_spec(spec)
spec.loader.exec_module(staging)


class Deployment(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.package = Path(temp.name, "candidate.zip")
        with zipfile.ZipFile(self.package, "w") as archive:
            archive.writestr("cloud-marketing/cabinet.mjs", "export const stagingOnly = true;")
        self.settings = {
            "GITHUB_REPOSITORY": "Rr1ckk/Flowera-max", "GITHUB_REF": staging.BRANCH,
            "FLOWERA_STAGING_ORIGIN": "https://test.apigw.yandexcloud.net",
            "FLOWERA_STAGING_FUNCTION": "f" * 20, "FLOWERA_STAGING_FOLDER": "d" * 20,
            "FLOWERA_STAGING_DEPLOY_ACCOUNT": "e" * 20,
            "FLOWERA_STAGING_DATABASE": "/ru-central1/stage/db", "FLOWERA_PRODUCTION_DATABASE": "/ru-central1/prod/db",
        }
        self.version = {
            "id": "b" * 20, "functionId": "f" * 20, "status": "ACTIVE",
            "runtime": "nodejs22", "entrypoint": "index.handler",
            "environment": {"CABINET_ORIGIN": self.settings["FLOWERA_STAGING_ORIGIN"],
                            "YDB_CONNECTION_STRING": "grpcs://ydb.yandexcloud.net/?database=/ru-central1/stage/db"},
            "secrets": [{"environmentVariable": "YANDEX_ANALYTICS_TOKEN"}],
        }
        self.writes = []
        self.migrations = 0
        self.healthy = True

    def send(self, path, token=None, payload=None, expected=(200,)):
        if "/functions/v1/functions/" in path:
            return json.dumps({"name": "flowera-cabinet-staging", "folderId": "d" * 20})
        if "/versions:byTag" in path:
            return json.dumps(self.version)
        if path.endswith("/versions"):
            self.writes.append(payload)
            self.version["id"] = ("r" if "versionId" in payload else "n") * 20
            return json.dumps({"id": "o" * 20, "done": True, "response": {"id": self.version["id"]}})
        if path.endswith("/marketing/api"):
            if not self.healthy:
                raise RuntimeError("gateway unavailable")
            self.assertEqual(expected, (401,))
            return b'{"error":"login"}'
        if path.endswith("/cabinet?marketing=7"):
            return b"Login"
        self.fail("Unexpected request")

    def migration(self):
        self.migrations += 1

    def run_deploy(self):
        return staging.deploy(self.package, self.settings, self.send, self.migration, lambda _: None, "synthetic")

    def test_verified_staging_deployment(self):
        self.assertEqual(self.run_deploy(), "n" * 20)
        self.assertEqual(self.migrations, 1)
        self.assertEqual(len(self.writes), 1)
        self.assertEqual(self.writes[0]["secrets"], self.version["secrets"])

    def test_failed_smoke_restores_previous_staging_version_only(self):
        self.healthy = False
        with self.assertRaisesRegex(RuntimeError, "Previous version restored"):
            self.run_deploy()
        self.assertEqual(self.writes[-1]["versionId"], "b" * 20)
        self.assertEqual(self.writes[-1]["functionId"], self.settings["FLOWERA_STAGING_FUNCTION"])
        self.assertEqual(self.migrations, 1)

    def test_production_targets_stopped_before_migration(self):
        self.settings["FLOWERA_STAGING_FUNCTION"] = staging.PRODUCTION_FUNCTION
        with self.assertRaisesRegex(RuntimeError, "dedicated staging"):
            self.run_deploy()
        self.assertEqual(self.migrations, 0)
        self.assertFalse(self.writes)


if __name__ == "__main__":
    unittest.main()
