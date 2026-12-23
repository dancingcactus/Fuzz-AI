"""A model per role, chosen in Settings › Under the hood: kept per app, so switching apps never hands one app another's model."""

from test_http import Server

from fuzz import config


class RoleModelConfig(Server):
    def test_a_per_client_model_wins_and_switching_apps_drops_back_to_the_default(self):
        cfg = {"engine": {"client": "claude-code", "model": "sonnet"}, "roles": {}}
        self.assertEqual(config.role_engine(cfg, "executor"), ("claude-code", "sonnet"))
        config.set_role_model(cfg, "executor", "claude-code", "opus")
        self.assertEqual(config.role_engine(cfg, "executor"), ("claude-code", "opus"))
        self.assertEqual(config.role_engine(cfg, "extractor"), ("claude-code", "sonnet"))   # other roles unchanged
        self.assertEqual(config.role_engine(cfg, "executor", model="haiku")[1], "haiku")     # --model still wins
        cfg["engine"]["client"] = "copilot"
        self.assertEqual(config.role_engine(cfg, "executor"), ("copilot", "sonnet"))
        config.set_role_model(cfg, "executor", "claude-code", "")
        self.assertEqual(cfg["roles"], {})   # nothing left behind

    def test_the_cli_override_for_every_client_still_works(self):
        cfg = {"engine": {"client": "claude-code"}, "roles": {"extractor": {"model": "haiku"}}}
        self.assertEqual(config.role_engine(cfg, "extractor")[1], "haiku")
        config.set_role_model(cfg, "extractor", "claude-code", "opus")
        self.assertEqual(config.role_engine(cfg, "extractor")[1], "opus")


class RecommendedDefaults(Server):
    def test_with_nothing_set_each_role_runs_on_its_recommended_model_on_claude_code_only(self):
        cfg = {"engine": {"client": "claude-code", "model": None}, "roles": {}}
        self.assertEqual({r: config.role_engine(cfg, r)[1] for r, _ in config.MODEL_ROLES},
                         {"executor": "opus", "extractor": "sonnet", "sender": "sonnet", "ask": "sonnet", "split": "haiku"})
        self.assertIsNone(config.role_engine(dict(cfg, engine={"client": "copilot"}), "executor")[1])
        self.assertEqual(config.role_engine(dict(cfg, engine={"client": "claude-code", "model": "sonnet"}), "executor")[1],
                         "sonnet")   # a model set for every role still wins over the recommendation


class RoleModelApi(Server):
    def setUp(self):
        super().setUp()
        self.core.update_config(lambda cfg: cfg.update(engine={"client": "claude-code", "model": None}))

    def test_settings_lists_every_role_and_saves_one(self):
        status, r = self.req("GET", "/engine/models")
        self.assertEqual(status, 200)
        self.assertEqual([x["role"] for x in r["roles"]], ["executor", "extractor", "sender", "ask", "split"])
        self.assertEqual((r["client"], r["default"]), ("claude-code", ""))
        self.assertIn("opus", r["suggest"])
        self.assertEqual({x["role"]: x["recommended"] for x in r["roles"]},
                         {"executor": "opus", "extractor": "sonnet", "sender": "sonnet", "ask": "sonnet", "split": "haiku"})
        status, r = self.req("PUT", "/engine/models", {"role": "extractor", "model": " sonnet "})
        self.assertEqual(status, 200)
        ex = next(x for x in r["roles"] if x["role"] == "extractor")
        self.assertEqual((ex["model"], ex["runs_on"]), ("sonnet", "sonnet"))
        self.assertEqual(config.role_engine(self.core.config, "extractor"), ("claude-code", "sonnet"))
        self.assertEqual(config.role_engine(self.core.config, "executor")[1], "opus")   # the recommended default
        self.req("PUT", "/engine/models", {"role": "extractor", "model": ""})
        self.assertNotIn("extractor", self.core.config["roles"])

    def test_bad_input_is_refused(self):
        for body, field in (({"role": "boss", "model": "opus"}, "role"), ({"role": "executor", "model": "rm -rf /"}, "model"),
                            ({"role": "executor", "model": 3}, "model")):
            status, err = self.req("PUT", "/engine/models", body)
            self.assertEqual((status, err["field"]), (400, field), body)

    def test_it_needs_an_app_first(self):
        self.core.update_config(lambda cfg: cfg.update(engine={"client": None, "model": None}))
        status, err = self.req("PUT", "/engine/models", {"role": "executor", "model": "opus"})
        self.assertEqual((status, err["field"]), (409, "client"))
