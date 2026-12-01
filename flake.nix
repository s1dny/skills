{
  description = "Agent skills, and the travel site that travel.aza.network runs";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs =
    { nixpkgs, ... }:
    let
      systems = [
        "x86_64-linux"
        "aarch64-linux"
        "aarch64-darwin"
      ];
      forAll = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
    in
    {
      packages = forAll (pkgs: rec {
        travel-site = pkgs.callPackage ./nix/travel-site.nix { };
        default = travel-site;
      });
      checks = forAll (pkgs: {
        travel-site = pkgs.callPackage ./nix/travel-site.nix { };
      });
    };
}
