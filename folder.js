"use strict";
/* A sound library kept as files in a folder on this computer, which the browser is
   allowed to use. Each sound is its own file, named after the sound, and a small info
   file beside them keeps where each came from. Chrome remembers the folder, and may ask
   to allow it again after a restart. The same file is used by Bass Station Grid and
   Protein Grid. */
const SoundFolder = (() => {
  const INFO = "library-info.json";
  const HANDLE_STORE = "kv";
  const HANDLE_KEY = "library-folder";

  // A name that's safe as a file name everywhere: no slashes, colons or the like.
  const cleanName = (raw) => String(raw ?? "").replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim()
    .replace(/^\.+/, "").slice(0, 60).trim();

  // The name, or the name with a number after it if that's taken.
  function uniqueName(name, taken) {
    const used = new Set([...taken].map((other) => other.toLowerCase()));
    let candidate = name;
    for (let number = 2; used.has(candidate.toLowerCase()); number += 1) candidate = `${name} ${number}`;
    return candidate;
  }

  const byName = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });

  /* Paths inside the library use "/", such as "Acid/Squelch" for Squelch.syx in the Acid
     folder. A file at the top has no folder: "". */
  const baseOf = (path) => String(path).split("/").pop();
  const dirOf = (path) => (String(path).includes("/") ? String(path).slice(0, String(path).lastIndexOf("/")) : "");
  const join = (dir, name) => (dir ? `${dir}/${name}` : name);

  // With deep, files in folders inside it too, named by their path, and every folder's
  // path added to folders. Folders starting with a dot are left out, and so are the
  // top-level folders named in skip, such as Patterns and Backups.
  async function listFiles(directory, extension, { deep = false, prefix = "", folders = [], skip = [] } = {}) {
    const files = [];
    for await (const [fileName, handle] of directory.entries()) {
      if (fileName.startsWith(".")) continue;
      if (handle.kind === "directory") {
        if (!deep || (!prefix && skip.includes(fileName))) continue;
        folders.push(join(prefix, fileName));
        files.push(...await listFiles(handle, extension, { deep, prefix: join(prefix, fileName), folders }));
        continue;
      }
      if (handle.kind !== "file" || !fileName.toLowerCase().endsWith(extension)) continue;
      const file = await handle.getFile();
      files.push({ name: join(prefix, fileName.slice(0, -extension.length)), bytes: new Uint8Array(await file.arrayBuffer()), modified: file.lastModified });
    }
    return files.sort((a, b) => byName(a.name, b.name));
  }

  // The folder a path is in, made if asked.
  async function dirFor(root, path, create = false) {
    let directory = root;
    for (const part of dirOf(path).split("/").filter(Boolean)) directory = await directory.getDirectoryHandle(part, { create });
    return directory;
  }

  async function writeFile(directory, fileName, bytes) {
    const handle = await directory.getFileHandle(fileName, { create: true });
    const writable = await handle.createWritable();
    await writable.write(new Uint8Array(bytes));
    await writable.close();
  }

  function handleStore(db, action, mode) {
    return new Promise((resolve, reject) => {
      const opening = indexedDB.open(db, 1);
      opening.onupgradeneeded = () => opening.result.createObjectStore(HANDLE_STORE);
      opening.onerror = () => reject(opening.error);
      opening.onsuccess = () => {
        const request = action(opening.result.transaction(HANDLE_STORE, mode).objectStore(HANDLE_STORE));
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      };
    });
  }

  /* db names where the folder choice is remembered, extension is the files' ending, and
     check(bytes) throws if a file isn't a sound. status is one of none, permission,
     missing, ready and unsupported. */
  /* With deep, the library takes in folders inside the folder too, and items are named
     by their path. */
  function create({ db, extension = ".syx", check, deep = false, skip = [] }) {
    const library = { folder: null, status: "none", items: [], info: {}, skipped: 0, folders: [] };

    library.supported = () => typeof window !== "undefined" && Boolean(window.showDirectoryPicker);

    library.refresh = async () => {
      try {
        const folders = [];
        const files = await listFiles(library.folder, extension, { deep, folders, skip });
        library.folders = folders.sort(byName);
        library.items = [];
        library.skipped = 0;
        for (const file of files) {
          try {
            check(file.bytes);
            library.items.push(file);
          } catch {
            library.skipped += 1;
          }
        }
        library.info = await library.readInfo();
        library.status = "ready";
      } catch {
        library.status = "missing";
        library.items = [];
      }
    };

    library.readInfo = async () => {
      try {
        const file = await (await library.folder.getFileHandle(INFO)).getFile();
        const info = JSON.parse(await file.text());
        return info && typeof info === "object" ? info : {};
      } catch {
        return {};
      }
    };

    library.saveInfo = () => writeFile(library.folder, INFO, new TextEncoder().encode(JSON.stringify(library.info, null, 2)));

    // Reconnects to the folder chosen last time, if Chrome still allows it.
    library.restore = async () => {
      if (!library.supported()) {
        library.status = "unsupported";
        return;
      }
      try {
        library.folder = (await handleStore(db, (store) => store.get(HANDLE_KEY), "readonly")) || null;
      } catch {
        library.folder = null;
      }
      if (!library.folder) {
        library.status = "none";
        return;
      }
      if (await library.folder.queryPermission({ mode: "readwrite" }) === "granted") await library.refresh();
      else library.status = "permission";
    };

    // Allows the remembered folder again, or asks for one. Returns false if cancelled.
    library.choose = async ({ another = false } = {}) => {
      if (library.status === "permission" && !another) {
        if (await library.folder.requestPermission({ mode: "readwrite" }) !== "granted") return false;
      } else {
        try {
          library.folder = await window.showDirectoryPicker({ id: db, mode: "readwrite" });
        } catch (error) {
          if (error.name === "AbortError") return false;
          throw error;
        }
        await handleStore(db, (store) => store.put(library.folder, HANDLE_KEY), "readwrite");
      }
      await library.refresh();
      return true;
    };

    // The names taken in a folder, "" for the top.
    const taken = (dir = "") => library.items.filter((item) => dirOf(item.name) === dir).map((item) => baseOf(item.name));
    const sortItems = () => library.items.sort((a, b) => byName(a.name, b.name));
    const writePath = async (path, bytes) => writeFile(await dirFor(library.folder, path, true), `${baseOf(path)}${extension}`, bytes);
    const removePath = async (path) => (await dirFor(library.folder, path)).removeEntry(`${baseOf(path)}${extension}`);
    async function moveInfo(from, to) {
      if (!library.info[from]) return;
      library.info[to] = library.info[from];
      delete library.info[from];
      await library.saveInfo();
    }

    // Saves a new sound under a free name, in a folder inside if given, and returns its path.
    library.add = async (name, bytes, details = {}, dir = "") => {
      const path = join(dir, uniqueName(cleanName(name) || "Sound", taken(dir)));
      await writePath(path, bytes);
      library.items.push({ name: path, bytes: new Uint8Array(bytes), modified: Date.now() });
      sortItems();
      if (Object.keys(details).length) {
        library.info[path] = details;
        await library.saveInfo();
      }
      return path;
    };

    // Writes bytes to a path, over what's there.
    library.write = (path, bytes) => writePath(path, bytes);

    // Renames a file, keeping it in its folder. Returns its new path.
    library.rename = async (item, name) => {
      const clean = cleanName(name);
      const dir = dirOf(item.name);
      if (!clean || clean === baseOf(item.name)) return item.name;
      const path = join(dir, uniqueName(clean, taken(dir).filter((other) => other !== baseOf(item.name))));
      await writePath(path, item.bytes);
      await removePath(item.name);
      await moveInfo(item.name, path);
      item.name = path;
      sortItems();
      return path;
    };

    // Writes new bytes over a sound's file, keeping its name.
    library.update = async (item, bytes) => {
      await writePath(item.name, bytes);
      item.bytes = new Uint8Array(bytes);
    };

    // Moves a file into another folder, "" for the top. Returns its new path.
    library.move = async (item, dir) => {
      if (dirOf(item.name) === dir) return item.name;
      const path = join(dir, uniqueName(baseOf(item.name), taken(dir)));
      await writePath(path, item.bytes);
      await removePath(item.name);
      await moveInfo(item.name, path);
      item.name = path;
      sortItems();
      return path;
    };

    // Makes a folder, inside another if given. Returns its path.
    library.makeFolder = async (name, inside = "") => {
      const clean = cleanName(name);
      if (!clean) throw new Error("A folder needs a name.");
      const path = join(inside, clean);
      await dirFor(library.folder, `${path}/x`, true);
      if (!library.folders.includes(path)) library.folders = [...library.folders, path].sort(byName);
      return path;
    };

    library.remove = async (item) => {
      await removePath(item.name);
      library.items = library.items.filter((other) => other !== item);
      if (library.info[item.name]) {
        delete library.info[item.name];
        await library.saveInfo();
      }
    };

    // Files in a folder inside the library, such as backups, ending in the library's
    // extension unless another is given.
    library.subfolder = async (name, ending = extension) => {
      const directory = await library.folder.getDirectoryHandle(name, { create: true });
      return {
        list: () => listFiles(directory, ending),
        write: (fileName, bytes) => writeFile(directory, `${fileName}${ending}`, bytes),
        remove: (fileName) => directory.removeEntry(`${fileName}${ending}`),
      };
    };

    return library;
  }

  return { baseOf, cleanName, create, dirOf, join, uniqueName };
})();

if (typeof module !== "undefined") module.exports = SoundFolder;
