const checkbox = document.querySelector("#prepare");
const status = document.querySelector("#status");
try {
  const { prepareVisibleClips } = await chrome.storage.local.get("prepareVisibleClips");
  checkbox.checked = prepareVisibleClips === true;
  checkbox.disabled = false;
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
