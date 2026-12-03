/**
 * The app as the stream tests need it: the same screen, mounted with a key
 * already set. The headless host has a synthetic filesystem, so the app cannot
 * read `.env` there; these tests stub the network instead, and only need the
 * client to accept that there is a key.
 */

import { mount } from "nsh";
import { config } from "../src/config";
import { Root } from "../src/ui/App";

config.apiKey = "test-key";
mount(Root);
