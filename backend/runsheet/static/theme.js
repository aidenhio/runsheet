// Runs before the page paints, so a dark theme never flashes white.
;(function () {
  var theme = localStorage.getItem("theme") || "system"
  var dark = theme === "dark" || (theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches)
  document.documentElement.classList.toggle("dark", dark)
})()
