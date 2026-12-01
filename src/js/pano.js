/**
 * pano.js —— 校验同源 /gallery/ 全景路径并挂载 PhotoSphereViewer（运行于独立标签页 pano.html）
 */
(function () {
    const urlParams = new URLSearchParams(window.location.search);
    const rawSrc = (urlParams.get("src") || "").trim();

    if (!rawSrc) {
        alert("No panorama image specified!");
        return;
    }

    let safeUrl;
    let decodedPath;
    try {
        if (/\\/.test(rawSrc) || /^\/\//.test(rawSrc)) {
            throw new Error("invalid path");
        }
        const parsed = new URL(rawSrc, window.location.origin);
        if (parsed.origin !== window.location.origin) {
            throw new Error("cross-origin");
        }
        try { decodedPath = decodeURIComponent(parsed.pathname); }
        catch (_) { decodedPath = parsed.pathname; }
        const segs = decodedPath.replace(/^\/+/, "").split("/");
        if (
            segs.length < 2 ||
            segs[0].toLowerCase() !== "gallery" ||
            segs.some(s => !s || s === "." || s === ".." || s.startsWith(".")) ||
            !/\.(?:jpg|jpeg|png|webp|gif)$/i.test(decodedPath)
        ) {
            throw new Error("invalid path");
        }
        safeUrl = parsed.pathname;
    } catch (_) {
        alert("Invalid panorama image path!");
        return;
    }

    const titleText = decodedPath.slice("/gallery/".length);
    document.title = titleText || "Panorama";

    new PhotoSphereViewer({
        panorama: safeUrl,
        container: document.getElementById("container"),
        time_anim: 1000,
        navbar: true,
        navbar_style: {
            backgroundColor: "rgba(58, 67, 77, 0.7)"
        }
    });
})();
