import { mountPanelApp } from "../../shared/webview/mountPanelApp";
import { BuildDetailsApp } from "./BuildDetailsApp";
import { installConsoleTheme } from "./lib/consoleTheme";
import { getInitialState } from "./state/buildDetailsState";
import "../../shared/webview/styles/base.css";
import "./styles.css";
import "../../jobHistory/webview/styles.css";

installConsoleTheme();
mountPanelApp(BuildDetailsApp, { initialState: getInitialState() });
