# Traceweave Shelf

Shelf is the browser app for [Traceweave](https://traceweave.org), at **[shelf.traceweave.org](https://shelf.traceweave.org)**.

Traceweave is an open specification, with free tools, for two related jobs: making a signed record of the exact content you have, and finding where one piece of content shares material with another. Anyone can check either result with the same open rules. Shelf puts both jobs in one browser workspace, and it does everything on your own device.

Traceweave is experimental. Formats and results may change as the specification develops.

## What you can do

- **Register** a file or pasted text. Shelf hashes the exact bytes and signs a record of them with a key held in your browser. You can add a creation time and an AI-use note if you want; both are your own claims, and nothing checks them. Shelf saves a card for the registration and lets you download it as a `.bundle.json` file.
- **Keep a Shelf** of your registration cards. Each card names the content by its digest and carries a portable `tw1-` reference.
- **Verify a registration** bundle, with or without the original file. Shelf reports each check separately: whether the record is well formed, whether the signature is valid, whether you trust the signing key, whether the file matches, and whether there is any external time evidence.
- **Fingerprint** source files to build a catalogue. Supported formats are Go (`.go`), Rust (`.rs`), TypeScript (`.ts` only, not `.tsx`), Python (`.py`) and plain text (`.txt`).
- **Compare** two pieces of text, two catalogues, or a catalogue against new files. Shelf shows the shared regions and lets you download the comparison report.
- **Replay a report** to check whether the same inputs still produce exactly the same comparison result.
- **Try the testing page**. Run a set of sample Go edits (reformatting, renaming, reordering, copied fragments, deliberate evasion) and see what the fingerprinting catches and what it misses, including its known misses.

## Your data

- Files and text are processed in your browser by the Traceweave engine, compiled to WebAssembly. They are not uploaded, and Shelf keeps no server copy.
- Your signing keys, cards, trusted-key list and settings are kept in this browser's local storage. Private signing keys are stored there **unencrypted**. Clearing your browser data deletes them.
- Cards keep pasted and sample text, but not the bytes of files you registered. A card's title starts as the file's name without its extension. You can edit it before you register. It is included in backups and exported badges.
- Backups are plain JSON files that include your **private signing keys unencrypted** and any pasted text kept on your cards. Store them like a password. Importing a backup replaces the cards, keys, trusted keys and look-back setting in this browser. Shelf shows a review first, so export your current data if you want to keep it.
- The page and its engine load over the network once, when you open Shelf. The line under the header says when that is done. After that Shelf makes no network requests of its own until you close or reload the page; links you follow, such as the documentation, open as usual.
- Size limits: 16 MiB per registered file, 1 MiB of pasted text, 1 MiB per fingerprinted source file (up to 32 files, 8 MiB in total), and 4 MiB per catalogue or report.

## What a result does and does not show

A registration shows that someone holding a particular key signed a record of particular bytes. It does not show who created the content, that the content is original, who owns it, or when it was made. Being the first to register is not being the first to create.

A comparison shows shared material under a stated profile. A match is not proof of ownership, authorship or copying, and it does not show which side came first. A missed match does not prove that no reuse happened.

## Learn more

- [Traceweave](https://traceweave.org): the project.
- [Documentation](https://docs.traceweave.org).
- [Specification](https://github.com/connorburgess/traceweave-spec), and its [roadmap](https://github.com/connorburgess/traceweave-spec/blob/main/ROADMAP.md) for what is planned.
- [`docs/`](docs/): technical notes on each Shelf flow, including its exact limits and how it is tested.

## Run it yourself

Shelf is a Next.js app.

```sh
npm ci
npm run dev
```

`npm run lint`, `npm run typecheck` and `npm run build` run the usual checks. The flow notes in [`docs/`](docs/) describe the test suites.

## License

Apache-2.0, as declared in `package.json`.
