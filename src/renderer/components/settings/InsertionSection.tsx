import {
  Group,
  OptionCards,
  Row,
  type SectionComponentProps,
} from "./SettingsRows";

// Renders the text insertion options.
export default function InsertionSection({
  context: c,
}: SectionComponentProps) {
  return (
    <Group title="Insertion">
      <Row wide title="Insert method">
        <OptionCards
          value={c.settings.injectionMode}
          options={[
            {
              value: "auto",
              label: "Auto",
              description: "Picks the best method for the active app.",
            },
            {
              value: "ax",
              label: "Accessibility API",
              description: "Types text through macOS accessibility.",
            },
            {
              value: "clipboard",
              label: "Copy only",
              description: "Copies text so you paste it yourself.",
            },
          ]}
          onChange={(value) => void c.updateSettings({ injectionMode: value })}
        />
      </Row>
    </Group>
  );
}
