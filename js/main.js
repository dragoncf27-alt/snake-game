// Shared script for the site's pages (the games have their own code).

// Keeps the copyright year in the footer up to date.
// The year written in the HTML is the fallback if scripts are turned off.
document.querySelectorAll("[data-year]").forEach((element) => {
  element.textContent = new Date().getFullYear();
});
