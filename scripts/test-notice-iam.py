"""Test the actual inline workflow offline. No checkout or SDK in the OIDC job."""
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
from textwrap import dedent
from unittest import TestCase, main
from unittest.mock import Mock
from urllib.error import HTTPError

workflow = (Path(__file__).resolve().parents[1] / ".github/workflows/flowera-notice-iam.yml").read_text()
source = dedent(workflow.split("<<'PY'\n", 1)[1].rsplit("\n          PY", 1)[0])
definitions, _ = source.rsplit("\ntry:\n    main()", 1)
folder = "a"*20
candidate = {"id":"b"*20, "folderId":folder, "name":"flowera-flowwow-private",
             "description":"confidential", "rule":{"payload":"confidential"}}


class Inventory(TestCase):
    def setUp(self):
        self.scope = {}
        exec(compile(definitions, "notice-iam", "exec"), self.scope)
        self.output = StringIO()

    def inspect(self, responses):
        read = self.scope["read"] = Mock(side_effect=responses)
        with redirect_stdout(self.output):
            self.scope["inventory"]("Test", folder, "credential")
        for value in (folder, candidate["id"], candidate["name"], "confidential", "credential"):
            self.assertNotIn(value, self.output.getvalue())
        return read

    def test_paged_and_filtered(self):
        role = {"roleId":"functions.editor", "subject":{"type":"serviceAccount","id":self.scope["deploy"]}}
        read = self.inspect([{"nextPageToken":"confidential"}, {"functions":[candidate]},
                             {"accessBindings":[role]}, {"triggers":[candidate]}])
        self.assertIn("functions.editor", self.output.getvalue())
        self.assertIn("triggers possible matches 1", self.output.getvalue())
        self.assertEqual(read.call_count, 4)

    def test_denial_and_mismatch_are_unknown(self):
        self.inspect([HTTPError("",403,"confidential",{},None),
                      {"triggers":[dict(candidate,folderId="c"*20)]}])
        self.assertIn("HTTP 403", self.output.getvalue())
        self.assertIn("unverified", self.output.getvalue())
        self.assertNotIn("visible", self.output.getvalue())

    def test_bounded_and_no_partial_counts(self):
        self.inspect([{"nextPageToken":"x"}]*5 + [{"triggers":[candidate,candidate]}])
        self.assertIn("incomplete", self.output.getvalue())
        self.assertNotIn("visible", self.output.getvalue())

    def test_workflow_boundary(self):
        compile(source, "notice-iam", "exec")
        self.assertIn("github.ref == 'refs/heads/main'", workflow)
        self.assertNotIn("uses:", workflow)
        self.assertNotIn("secrets.", workflow)
        self.assertEqual(source.count("opener.open("), 2)
        self.assertIn('method="GET"', source)
        self.assertIn('opener.open("https://auth.yandex.cloud/oauth/token",form', source)


if __name__ == "__main__":
    main()
