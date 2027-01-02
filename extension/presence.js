// Lets a Showroom page know the extension is installed. Does nothing on other sites.
if (document.querySelector('meta[name="application-name"][content="Showroom"]')) {
  document.documentElement.dataset.showroomSync = chrome.runtime.getManifest().version;
}
