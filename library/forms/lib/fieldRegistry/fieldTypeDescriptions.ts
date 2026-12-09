// SPDX-License-Identifier: Apache-2.0

/** Display names of canonical field types for the Designer and MCP clients. */
export const fieldTypeDisplayNames: Readonly<Record<string, string>> = {
  'faims-custom::TextField': 'Text field',
  'faims-custom::DateTimePicker': 'Date and time picker',
  'faims-custom::DatePicker': 'Date only picker',
  'faims-custom::MonthPicker': 'Month only picker',
  'faims-custom::Checkbox': 'Checkbox',
  'faims-custom::FileUploader': 'Upload a File',
  'faims-custom::AudioRecorder': 'Audio Recorder',
  'mapping-plugin::MapFormField': 'Map Field',
  'faims-custom::MultiSelect': 'Select multiple',
  'faims-custom::RadioGroup': 'Select single',
  'faims-custom::RichText': 'RichText',
  'faims-custom::RelatedRecordSelector': 'Add Related Record',
  'faims-custom::Select': 'Select single (legacy dropdown)',
  'faims-custom::AdvancedSelect': 'Select Field (Hierarchical)',
  'faims-custom::TakePhoto': 'Take Photo',
  'faims-custom::TakePoint': 'Take point',
  'faims-custom::TemplatedStringField': 'Templated String Field',
  'qrcode::QRCodeFormField': 'Scan QR Code',
  'faims-custom::AddressField': 'Address',
  'faims-custom::NumberField': 'Number field',
  'faims-custom::Email': 'Email',
  'faims-custom::PercentageSlider': 'Percentage Slider',
  'faims-custom::ComputedNumber': 'Computed Number',
  'faims-custom::ComputedText': 'Computed Text',
  'faims-custom::ParentFieldDisplay': 'Parent Field Value',
};

/** Descriptions of canonical field types for the Designer and MCP clients. */
export const fieldTypeDescriptions: Readonly<Record<string, string>> = {
  'faims-custom::TextField':
    'Single or multi-line text input (short or long answer) with optional speech-to-text',
  'faims-custom::DateTimePicker': 'Select a calendar date and precise time',
  'faims-custom::DatePicker': 'Choose a calendar date (no time)',
  'faims-custom::MonthPicker': 'Pick a month and year only',
  'faims-custom::Checkbox':
    'Deprecated boolean yes/no toggle — replaced by Select single with Yes/No options.',
  'faims-custom::FileUploader': 'Attach one or more files to the record',
  'faims-custom::AudioRecorder': 'Record and attach audio clips via microphone',
  'mapping-plugin::MapFormField':
    'Interactive map for selecting a point, line or polygon',
  'faims-custom::MultiSelect':
    'Pick several options from a list (expanded checklist by default, optional dropdown)',
  'faims-custom::RadioGroup':
    'Single-choice list (expanded checklist by default, optional dropdown display)',
  'faims-custom::RichText': 'Add formatted text to your form',
  'faims-custom::RelatedRecordSelector': 'Add a child or other linked record',
  'faims-custom::Select':
    'Deprecated MUI-dropdown variant — replaced by Select single (radio).',
  'faims-custom::AdvancedSelect':
    'Hierarchical dropdown supporting nested options',
  'faims-custom::TakePhoto': 'Capture and attach an image via camera',
  'faims-custom::TakePoint': 'Record GPS location coordinates',
  'faims-custom::TemplatedStringField': 'Auto-generates text from a template',
  'qrcode::QRCodeFormField': 'Scan and store a QR-code value',
  'faims-custom::AddressField': 'Structured street address input',
  'faims-custom::NumberField':
    'Numeric input with integer/decimal mode and optional minimum/maximum limits',
  'faims-custom::Email': 'Validates and captures an e-mail address',
  'faims-custom::PercentageSlider':
    'Slider for selecting a percentage with optional step',
  'faims-custom::ComputedNumber':
    'Calculates a number from an expression over other fields',
  'faims-custom::ComputedText':
    'Builds text from an expression over other fields',
  'faims-custom::ParentFieldDisplay':
    'Displays a value from the parent record (read-only)',
};
