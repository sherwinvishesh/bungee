# Written by scripts/homebrew-cask.mjs from release/Bungee-0.1.0-mac-arm64.zip.
# Run it again rather than editing this file.
cask "bungee" do
  version "0.1.0"
  sha256 "aa9d152a8efb2941f6fc961fb4801907dfe2245ab9e52d10c018f77edc15de1b"

  url "https://github.com/OWNER/bungee/releases/download/v#{version}/Bungee-#{version}-mac-arm64.zip"
  name "Bungee"
  desc "Desktop agent that can snap back what it did"
  homepage "https://github.com/OWNER/bungee"

  livecheck do
    url :url
    strategy :github_latest
  end

  depends_on arch: :arm64
  depends_on macos: :sonoma

  app "Bungee.app"

  zap trash: [
    "~/Library/Application Support/Bungee Playground",
    "~/Library/Application Support/Bungee",
    "~/Library/Caches/app.bungee.desktop",
    "~/Library/HTTPStorages/app.bungee.desktop",
    "~/Library/Preferences/app.bungee.desktop.plist",
    "~/Library/Saved Application State/app.bungee.desktop.savedState",
  ]

  caveats <<~EOS
    Bungee is not notarised by Apple, so macOS blocks it the first time you open it.
    To open it, go to System Settings > Privacy & Security, scroll down to the
    message about Bungee and press Open Anyway.

    After every upgrade, macOS treats the new build as a new app, so Bungee may
    say Accessibility or Screen Recording is off although its switch is on. Press
    Reset under Permissions in Bungee's Settings, then turn Bungee on again when
    macOS asks. Or, in System Settings > Privacy & Security > Accessibility, remove
    the old Bungee entry with the minus (-) button and turn on the new one. Do the
    same in Screen Recording.
  EOS
end
