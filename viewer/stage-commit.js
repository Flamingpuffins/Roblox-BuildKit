// The browser and MCP commit the same reviewed revision, payload and exact Studio target.
export function setupStageCommit({ button, session, post, current, report }) {
  const dialog = document.createElement("dialog");
  dialog.style.cssText = "background:#18202b;color:#ecf0f5;border:1px solid #596579;border-radius:12px;padding:24px;max-width:600px;width:calc(100% - 64px)";
  dialog.innerHTML = `<h2 style="margin-top:0">Port Stage to Studio</h2>
    <p>Review the managed root and enabled generators before committing.</p>
    <form method="dialog" style="display:grid;gap:12px">
      <label>Operation <select name="mode"><option value="append">Create a new root</option><option value="update-existing">Replace an existing root’s owned content</option></select></label>
      <label>Build ID <input name="buildId" required pattern="[A-Za-z0-9][A-Za-z0-9_\\-]{0,63}"></label>
      <label>Root name <input name="rootName" placeholder="Automatic for a new root"></label>
      <pre role="status" style="white-space:pre-wrap;overflow-wrap:anywhere;max-height:40vh;overflow:auto"></pre>
      <div style="display:flex;gap:10px;justify-content:flex-end"><button value="cancel" formnovalidate>Close</button><button type="button" data-preview>Review</button><button type="button" data-commit disabled>Commit reviewed content</button></div>
    </form>`;
  document.body.append(dialog);
  const form = dialog.querySelector("form"), output = dialog.querySelector("pre");
  const preview = dialog.querySelector("[data-preview]"), commit = dialog.querySelector("[data-commit]");
  form.elements.buildId.value = `stage-${session}`.slice(0, 64);
  let reviewed = null;
  let requestVersion = 0;
  const invalidate = () => { requestVersion++; reviewed = null; commit.disabled = true; };
  form.addEventListener("input", invalidate);
  dialog.addEventListener("close", invalidate);
  button.addEventListener("click", () => { invalidate(); output.textContent = ""; dialog.showModal(); });
  preview.addEventListener("click", async () => {
    if (!form.reportValidity()) return;
    invalidate(); preview.disabled = true;
    const version = requestVersion;
    try {
      const mode = form.elements.mode.value;
      const rootName = form.elements.rootName.value.trim();
      const data = await post("/stage/commit", { action: "preview", mode, buildId: form.elements.buildId.value, ...(rootName ? { rootName } : {}), expectedExisting: mode === "update-existing", ...current() }, "review commit");
      if (version !== requestVersion || !dialog.open) return;
      reviewed = data.result;
      form.elements.rootName.value = reviewed.rootName;
      output.textContent = `Studio: ${reviewed.target.place}\nRoot: ${reviewed.root.path}\n${reviewed.replacementScope}\nOperations: ${reviewed.ops}\nEnabled generators: ${reviewed.generators.join(", ") || "none"}\nRevision: ${reviewed.expectedRevision}\nPayload: ${reviewed.payloadDigest}\n${reviewed.rollback}`;
      commit.disabled = false;
    } catch (error) { if (version === requestVersion && dialog.open) output.textContent = error.message; }
    finally { preview.disabled = false; }
  });
  commit.addEventListener("click", async () => {
    if (!reviewed) return;
    const review = reviewed;
    invalidate(); preview.disabled = true;
    try {
      await post("/stage/commit", { action: "commit", mode: review.mode, buildId: review.buildId, rootName: review.rootName, expectedExisting: review.expectedExisting, instanceEpoch: review.instanceEpoch, expectedRevision: review.expectedRevision, reviewToken: review.reviewToken }, "port reviewed content");
      form.elements.mode.value = "update-existing";
      dialog.close();
    } catch (error) { output.textContent = error.message; report(`port unavailable: ${error.message}`, "error"); }
    finally { preview.disabled = false; }
  });
}
