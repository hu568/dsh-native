/**
 * The app with a key and a session directory of its own, for the tests that
 * read what it saved without touching the real session folder.
 */

import { mount } from "nsh";
import { join } from "path";
import { config } from "../src/config";
import { appRoot } from "../src/paths";
import { Root } from "../src/ui/App";

config.apiKey = "test-key";
config.sessionDir = join(appRoot(), ".sessions", "ui-test");
mount(Root);
