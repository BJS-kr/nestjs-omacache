// Run as a child process: a persistent cache with a refresh timer and nothing
// else to do. The process must end by itself.
import { Cache } from "../../cache";

const Persistent = Cache().persistent();

class Service {
  async load() {
    return "value";
  }
}
const descriptor = Object.getOwnPropertyDescriptor(Service.prototype, "load")!;
Persistent({ key: "config", refreshInterval: 60_000 })(Service.prototype, "load", descriptor);
Object.defineProperty(Service.prototype, "load", descriptor);

new Service().load().then((value) => {
  if (value !== "value") process.exit(1);
});
