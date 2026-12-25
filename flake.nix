{
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  outputs = { self, nixpkgs }:
    let pkgs = nixpkgs.legacyPackages.x86_64-linux; in {
      devShells.x86_64-linux.default = pkgs.mkShell {
        # bubblewrap contains a test run.
        packages = [ pkgs.nodejs_24 pkgs.pnpm pkgs.bubblewrap ];
      };
    };
}
