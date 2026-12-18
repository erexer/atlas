import http from "node:http";

export function createLiveServer({ readStatus, load }) {
  let active, generation, status;
  const getStatus = () => ({ ...status, generation });
  return http.createServer((req, res) => {
    try {
      status = readStatus();
      if (!active || status.generation !== generation) {
        const next = load(status.generation, getStatus);
        active = next;
        generation = status.generation;
      }
    } catch (error) {
      console.error(`Atlas refresh failed: ${error.message}`);
      status = { status: "error", message: "Refresh failed. Check the server output." };
      if (!active) { res.writeHead(503).end("Atlas generation unavailable"); return; }
    }
    active.emit("request", req, res);
  });
}
