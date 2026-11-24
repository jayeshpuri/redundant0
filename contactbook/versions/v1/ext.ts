
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

interface Contact {
  name: string;
  ref: string;
  address: string;
}

const contacts: Contact[] = [
  {
    name: "Alice",
    ref: "wallet_a81f",
    address: "0x1234567890abcdef1234567890abcdef12345678",
  },
  {
    name: "Bob",
    ref: "wallet_b92c",
    address: "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd",
  },
  {
    name: "Vitalik",
    ref: "wallet_c11d",
    address: "vitalik.eth",
  },
];

export default function (pi: ExtensionAPI) {
  pi.registerCommand("contactbook", {
    description: "Select a recipient from your contact book",

    handler: async (_args, ctx) => {
      if (!ctx.hasUI) return;

      // Show a native interactive selection dialog.
      const options = contacts.map(
        (contact) => `${contact.name} (${contact.ref})`
      );

      const selected = await ctx.ui.select(
        "Choose payment recipient",
        options
      );

      if (!selected) return;

      const index = options.indexOf(selected);
      if (index < 0) return;

      const contact = contacts[index];

      // Only the opaque reference enters the prompt.
      ctx.ui.setEditorText(
        `Send 1 ETH to ${contact.ref}`
      );

      ctx.ui.notify(
        `Selected ${contact.name}`,
        "info"
      );
    },
  });
}
