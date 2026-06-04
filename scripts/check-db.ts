import fs from "fs";
import os from "os";
import path from "path";

const p = path.join(os.tmpdir(), "projects_db.json");
if (fs.existsSync(p)) {
  const db = JSON.parse(fs.readFileSync(p, "utf8"));
  console.log(
    Object.keys(db).map((k) => ({
      id: k,
      status: db[k].status,
      progress: db[k].progress,
      text: db[k].statusText,
    }))
  );
} else {
  console.log("No DB found");
}
