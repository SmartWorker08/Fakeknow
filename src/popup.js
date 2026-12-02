const checkbox = document.querySelector("#prepare");
const exa = document.querySelector("#exa");
const status = document.querySelector("#status");
try {
  const { prepareVisibleClips, useExaSearch } = await chrome.storage.local.get(["prepareVisibleClips", "useExaSearch"]);
  checkbox.checked = prepareVisibleClips === true;
  exa.checked = useExaSearch === true;
  checkbox.disabled = exa.disabled = false;
} catch {
  status.textContent = "Could not load settings.";
}
checkbox.addEventListener("change", async () => {
  try {
    await chrome.storage.local.set({ prepareVisibleClips: checkbox.checked });
    status.textContent = checkbox.checked ? "Background preparation is on." : "Background preparation is off.";
  } catch {
    checkbox.checked = !checkbox.checked;
    status.textContent = "Could not save this setting.";
  }
});
exa.addEventListener("change", async () => {
  const checked = exa.checked;
  exa.disabled = true;
  try {
    await chrome.storage.local.set({ useExaSearch: checked });
    status.textContent = checked ? "Exa web search is on." : "Exa web search is off.";
  } catch {
    exa.checked = !checked;
    status.textContent = "Could not save this setting.";
  } finally { exa.disabled = false; }
});
