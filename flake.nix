{
  description = "tstodon development environment";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs =
    { nixpkgs, ... }:
    let
      systems = [
        "x86_64-linux"
        "aarch64-linux"
        "x86_64-darwin"
        "aarch64-darwin"
      ];
      forAllSystems = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});

      # nixpkgs' pnpm (12.9.0) cannot read the `lockfile` setting in
      # pnpm-workspace.yaml, so it fails before it can switch to the version
      # `packageManager` in package.json names. This one switches by itself: a
      # new `packageManager` version needs no change here.
      pnpmVersion = "12.29.0";
      pnpmBuilds = {
        # The musl builds are static, so they need no patching on NixOS.
        x86_64-linux = {
          name = "linux-x64-musl";
          hash = "sha512-zUBAx9QItglXuR1ds6BYCNi/K+jYzIshfOUZca8wrbarVv9l6dsck7YDTV5Lu/I5slG5+N83wo7txij9azzdnQ==";
        };
        aarch64-linux = {
          name = "linux-arm64-musl";
          hash = "sha512-QLxTQdIv48YhEDVpqjjWPO1DHOalo0mHKf64yxwFpItf0M1oJS9+DdGj2OKB6g65ZIB9RAsImV4rOl66Zm/VqQ==";
        };
        x86_64-darwin = {
          name = "darwin-x64";
          hash = "sha512-/zm+wzVr5L3KUXobSRf7o2XKKxwF4wuD+b0XiuvvU2vRvRi8QsBgDr1YBkZekaHzl879Rnmqa1KJOxcriby0eA==";
        };
        aarch64-darwin = {
          name = "darwin-arm64";
          hash = "sha512-TORKHG9GItCv7/14kQ6zZXSn/bygexOmhQGQnGHNVMjOZnIGO//3tgyXFJGYUhsVCst9F3JllzvWfFikxpE9HA==";
        };
      };
      pnpmFor =
        pkgs:
        let
          build = pnpmBuilds.${pkgs.stdenv.hostPlatform.system};
        in
        pkgs.stdenvNoCC.mkDerivation {
          pname = "pnpm";
          version = pnpmVersion;
          src = pkgs.fetchurl {
            url = "https://registry.npmjs.org/@pnpm/exe.${build.name}/-/exe.${build.name}-${pnpmVersion}.tgz";
            inherit (build) hash;
          };
          # The binary is signed on macOS; stripping it would break that.
          dontStrip = true;
          installPhase = ''
            runHook preInstall
            install -Dm755 pnpm "$out/bin/pnpm"
            runHook postInstall
          '';
          meta.mainProgram = "pnpm";
        };
    in
    {
      devShells = forAllSystems (pkgs: {
        default = pkgs.mkShell {
          packages = [
            pkgs.nodejs_26
            (pnpmFor pkgs)
            pkgs.wrangler
            pkgs.process-compose
          ];
        };
      });

      formatter = forAllSystems (pkgs: pkgs.nixfmt-rfc-style);
    };
}
