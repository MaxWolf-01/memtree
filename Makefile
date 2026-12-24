.PHONY: install check test coverage pack upstream release-patch release-minor release-major
SHELL := /bin/bash
RUN := nix develop -c

install:
	$(RUN) pnpm install --frozen-lockfile

check:
	$(RUN) pnpm run check

# In a PID namespace of its own, so nothing a test starts outlives the run, with no user bus and a limit on what it writes.
CONTAINED = prlimit --fsize=200000000 bwrap --unshare-pid --die-with-parent --dev-bind / / --proc /proc \
	$(if $(wildcard /run/user/$(shell id -u)),--tmpfs /run/user/$(shell id -u)) --setenv DBUS_SESSION_BUS_ADDRESS unix:path=/dev/null

test:
	@$(RUN) $(CONTAINED) pnpm --silent test

coverage:
	@$(RUN) $(CONTAINED) pnpm --silent run coverage

# The tarball a release carries.
pack:
	$(RUN) npm pack

# What pi-optchat's core changed since the baseline in UPSTREAM.md.
upstream:
	@tools/upstream

# Bumps the version in a commit and a tag, and puts the tarball on a GitHub release.
release-patch release-minor release-major: release-%: check test
	@test "$$(git branch --show-current)" = master || { echo "error: releases are cut from master" >&2; exit 1; }
	$(RUN) npm version $* -m "chore: release %s"
	$(MAKE) pack
	version=$$(sed -n 's/^  "version": "\(.*\)",$$/\1/p' package.json) && git push origin master "v$$version" && \
		gh release create "v$$version" "memtree-$$version.tgz" --generate-notes
