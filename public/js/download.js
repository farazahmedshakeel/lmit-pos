import { installerFor, fileSize, RELEASES_PAGE } from './releases.js';

const meta = (kind) => document.getElementById(`dl-${kind}-meta`);

async function startDownload(kind) {
  const button = document.getElementById(`dl-${kind}`);
  const label = button.textContent;
  button.disabled = true;
  button.textContent = 'Finding the latest release...';
  const box = meta(kind);
  box.textContent = '';
  try {
    const item = await installerFor(kind);
    if (item.direct) {
      const details = [item.version, fileSize(item.size)].filter(Boolean).join(' · ');
      box.textContent = `Starting your download${details ? ` (${details})` : ''}. If it does not start, click the button again.`;
    } else {
      box.textContent = 'The direct file is not ready yet. The releases page will open so you can choose the installer.';
    }
    window.open(item.url, '_blank', 'noopener');
    if (!item.direct) window.location.href = RELEASES_PAGE;
  } catch {
    box.textContent = "We're having trouble connecting. Please try again.";
  }
  button.disabled = false;
  button.textContent = label;
}

document.querySelectorAll('[data-kind]').forEach((button) => {
  button.addEventListener('click', () => startDownload(button.dataset.kind));
});
