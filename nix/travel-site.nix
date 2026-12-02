# travel.aza.network's server: src/travel/site, run by Bun. It has no dependencies; it bundles
# the map viewer (the travel skill's template) when it starts.
{
  lib,
  stdenvNoCC,
  bun,
  makeWrapper,
}:
stdenvNoCC.mkDerivation {
  pname = "travel-site";
  # Not the commit: the build depends only on the files below.
  version = "0";
  src = lib.fileset.toSource {
    root = ../.;
    fileset = lib.fileset.unions [
      ../src/travel/page.ts
      ../src/travel/place-info.ts
      ../src/travel/site
      ../skills/travel/assets/template/index.html
      ../skills/travel/assets/template/map.ts
    ];
  };
  nativeBuildInputs = [ makeWrapper ];
  dontBuild = true;

  installPhase = ''
    runHook preInstall
    mkdir -p $out/share/travel-site $out/bin
    cp -R . $out/share/travel-site/
    makeWrapper ${lib.getExe bun} $out/bin/travel-site \
      --add-flags "--no-install $out/share/travel-site/src/travel/site/server.ts"
    runHook postInstall
  '';

  # The viewer bundles from the store as it will when the server starts.
  doInstallCheck = true;
  installCheckPhase = ''
    runHook preInstallCheck
    cd $out/share/travel-site
    BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 ${lib.getExe bun} --no-install -e \
      'const p = await import("./src/travel/page.ts"); const js = await p.bundleViewer(p.template); if (js.length < 10000) throw new Error("viewer bundle is empty")'
    runHook postInstallCheck
  '';

  meta.mainProgram = "travel-site";
}
