import "./ui.less";
import { installGlobalApi } from "./runtime/global-api";
import { logError } from "./metadata/logger";
import { startManagedWebUIAsync } from "./runtime/soft-navigation";

installGlobalApi();

void startManagedWebUIAsync().catch(error => {
    logError("Web client failed to start.", error);
});
