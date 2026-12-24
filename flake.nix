{
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  outputs = { self, nixpkgs }:
    let pkgs = nixpkgs.legacyPackages.x86_64-linux; in {
      devShells.x86_64-linux.default = pkgs.mkShell {
        # bubblewrap contains a test run, jq reads the version for a release.
        packages = [ pkgs.nodejs_24 pkgs.pnpm pkgs.bubblewrap pkgs.jq ];
      };
    };
}
