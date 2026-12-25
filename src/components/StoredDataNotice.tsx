"use client";

import React from "react";
import { localBackupDateStamp } from "@/lib/card-display";
import { storedDataProblem, storedDataText, unusableEntryCount, type ShelfData } from "@/lib/stored-data";
import { DownloadIcon } from "./Icons";

function downloadStoredData() {
  const url = URL.createObjectURL(new Blob([storedDataText()], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `traceweave-shelf-stored-data-${localBackupDateStamp(new Date().toISOString())}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

/** Says when stored keys, cards or trusted keys cannot be read, so that a gap never looks like an empty Shelf. */
export function StoredDataNotice({ data }: { data: ShelfData }) {
  const problem = storedDataProblem(data);
  const unusable = unusableEntryCount(data);
  if (!problem && unusable === 0) return null;
  return (
    <div className="container">
      <div className="panel stored-data-notice" role="alert">
        {problem === "blocked" ? (
          <p>This browser does not let Shelf read its stored data. Shelf cannot show or save your keys and cards.</p>
        ) : (
          <>
            <p>
              {problem
                ? "Shelf cannot read some of the data stored in this browser. Shelf has not deleted anything and will not save over it."
                : unusable === 1
                  ? "Shelf cannot read 1 stored entry. It was not deleted, and everything else works."
                  : `Shelf cannot read ${unusable} stored entries. They were not deleted, and everything else works.`}
            </p>
            <p>
              Download the stored data to keep a copy. It is not a backup, and Shelf cannot import it. It can
              include your private signing keys, unencrypted. Anyone who has those keys can
              sign as you.
            </p>
            {problem && (
              <p>
                To use Shelf again, download the data first, then clear this site&apos;s data in your browser
                settings. This deletes the keys and cards stored here.
              </p>
            )}
            <button type="button" className="btn btn-sm" onClick={downloadStoredData}>
              <DownloadIcon size={13} />
              Download stored data
            </button>
          </>
        )}
      </div>
    </div>
  );
}
