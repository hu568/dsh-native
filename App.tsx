/**
 * The app: one screen, mounted. What it is made of is fixed here, at build
 * time: an agent loop, seven tools, one client, one session store.
 */

import { mount } from "nsh";
import { Root } from "./src/ui/App";

mount(Root);
