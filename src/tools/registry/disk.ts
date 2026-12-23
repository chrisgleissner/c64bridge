import {
  createOperationDispatcher,
  defineToolModule,
  discriminatedUnionSchema,
  OPERATION_DISCRIMINATOR,
  type JsonSchema,
} from "../types.js";
import { storageModule } from "../storage.js";
import { metaModule } from "../meta/index.js";
import {
  buildDescriptorIndex,
  ensureDescriptor,
  extendSchemaWithOp,
  createOperationHandlers,
  invokeModuleTool,
  type GroupedOperationConfig,
  type GenericOperationMap,
} from "./utils.js";
import {
  arraySchema,
  booleanSchema,
  numberSchema,
  objectSchema,
  optionalSchema,
  stringSchema,
} from "../schema.js";
import { ToolExecutionError, ToolUnsupportedPlatformError, ToolValidationError } from "../errors.js";
import { cancelledResult } from "../types.js";
import { textResult } from "../responses.js";
import { uploadToDevice } from "../../deviceUpload.js";
import { buildImage, buildImageArgsSchema, readImage, readImageArgsSchema } from "../diskFiles.js";

const storageDescriptorIndex = buildDescriptorIndex(storageModule);
const metaDescriptorIndex = buildDescriptorIndex(metaModule);

type DiskAttachmentMode = "readwrite" | "readonly" | "unlinked";
type DiskImageFormat = "d64" | "d71" | "d81" | "dnp";
type DiskTypeOverride = "d64" | "g64" | "d71" | "g71" | "d81";
type DriveMode = "1541" | "1571" | "1581";

type DiskMountArgs = {
  drive: string;
  image: string;
  type?: string;
  attachmentMode?: string;
  location?: string;
  driveMode?: string;
  waitForLoad?: boolean;
  verify: boolean;
  powerOnIfNeeded: boolean;
  resetAfterMount: boolean;
  maxRetries: number;
  retryDelayMs: number;
};

type CreateImageArgs = {
  format: string;
  path: string;
  diskname?: string;
  tracks?: number;
};

type PrintBitmapArgs = {
  printer: string;
  columns: readonly number[];
  repeats?: number;
  useSubRepeat?: number;
  secondaryAddress?: number;
  ensureMsb: boolean;
  mode?: string;
  density?: number;
  timesPerLine?: number;
};

const diskMountArgsSchema = objectSchema<DiskMountArgs>({
  description: "Mount a disk image with optional verification and drive preparation.",
  properties: {
    drive: stringSchema({
      description: "Drive: 8, drive8, a or b.",
      minLength: 1,
    }),
    image: stringSchema({
      description: "Disk image path (absolute or Ultimate).",
      minLength: 1,
    }),
    type: optionalSchema(stringSchema({
      description: "Override detected type.",
      enum: ["d64", "g64", "d71", "g71", "d81"],
    })),
    attachmentMode: optionalSchema(stringSchema({
      description: "unlinked: writes not saved; not on VICE.",
      enum: ["readwrite", "readonly", "unlinked"],
    })),
    location: optionalSchema(stringSchema({
      description: "Default device. host uploads (verify=false); type from extension.",
      enum: ["device", "host"],
    })),
    driveMode: optionalSchema(stringSchema({
      description: "Drive type to set first.",
      enum: ["1541", "1571", "1581"],
    })),
    waitForLoad: optionalSchema(booleanSchema({
      description: "VICE: false returns during first LOAD.",
    })),
    verify: booleanSchema({
      description: "Power on, mount, reset, verify.",
      default: false,
    }),
    powerOnIfNeeded: booleanSchema({
      description: "Power on first (verify=true).",
      default: true,
    }),
    resetAfterMount: booleanSchema({
      description: "Reset drive after (verify=true).",
      default: true,
    }),
    maxRetries: numberSchema({
      description: "Mount retries (verify=true).",
      integer: true,
      minimum: 0,
      maximum: 5,
      default: 2,
    }),
    retryDelayMs: numberSchema({
      description: "Delay between retries (verify=true).",
      integer: true,
      minimum: 0,
      maximum: 5000,
      default: 500,
    }),
  },
  required: ["drive", "image"],
  additionalProperties: false,
});

const createImageArgsSchema = objectSchema<CreateImageArgs>({
  description: "Create a blank disk image. Fails if the file already exists.",
  properties: {
    format: stringSchema({
      description: "Disk image format to create.",
      enum: ["d64", "d71", "d81", "dnp"],
    }),
    path: stringSchema({
      description: "Destination path on the Ultimate filesystem.",
      minLength: 1,
    }),
    diskname: optionalSchema(stringSchema({
      description: "Disk label (1-16 characters).",
      minLength: 1,
      maxLength: 16,
    })),
    tracks: optionalSchema(numberSchema({
      description: "Track count (D64 supports 35 to 41; DNP requires explicit tracks).",
      integer: true,
      minimum: 1,
      maximum: 255,
    })),
  },
  required: ["format", "path"],
  additionalProperties: false,
});

const printBitmapArgsSchema = objectSchema<PrintBitmapArgs>({
  description: "Print a bitmap row using Commodore or Epson workflows.",
  properties: {
    printer: stringSchema({
      description: "Target printer family.",
      enum: ["commodore", "epson"],
      default: "commodore",
    }),
    columns: arraySchema(numberSchema({
      description: "Bitmap column byte (0-255).",
      integer: true,
      minimum: 0,
      maximum: 255,
    }), {
      description: "Sequence of bitmap columns.",
      minItems: 1,
    }),
    repeats: optionalSchema(numberSchema({
      description: "Number of times to repeat the row (1-255).",
      integer: true,
      minimum: 1,
      maximum: 255,
    })),
    useSubRepeat: optionalSchema(numberSchema({
      description: "Repeat the next byte this many times (Commodore BIM SUB).",
      integer: true,
      minimum: 1,
      maximum: 255,
    })),
    secondaryAddress: optionalSchema(numberSchema({
      description: "Secondary address for device 4 (0 or 7).",
      integer: true,
      minimum: 0,
      maximum: 7,
    })),
    ensureMsb: booleanSchema({
      description: "Ensure MSB set for Commodore printers.",
      default: true,
    }),
    mode: optionalSchema(stringSchema({
      description: "Epson ESC/P graphics mode (K/L/Y/Z/*).",
      minLength: 1,
      maxLength: 1,
    })),
    density: optionalSchema(numberSchema({
      description: "Density parameter when using Epson mode '*'.",
      integer: true,
      minimum: 0,
      maximum: 3,
    })),
    timesPerLine: optionalSchema(numberSchema({
      description: "Number of times to print the row per line (1-10).",
      integer: true,
      minimum: 1,
      maximum: 10,
    })),
  },
  required: ["printer", "columns"],
  additionalProperties: false,
});

type UploadArgs = {
  inputPath: string;
  path: string;
  overwrite: boolean;
};

const uploadArgsSchema = objectSchema<UploadArgs>({
  description: "Upload a host file or folder to Ultimate storage over FTP.",
  properties: {
    inputPath: stringSchema({
      description: "Host file/folder.",
      minLength: 1,
    }),
    path: stringSchema({
      description: "Device folder, e.g. /USB2/Demos",
      minLength: 1,
    }),
    overwrite: booleanSchema({
      description: "Replace files",
      default: false,
    }),
  },
  required: ["inputPath", "path"],
  additionalProperties: false,
});

const UPLOAD_DESCRIPTION = "Upload a host file/folder to SD or USB via FTP. "
  + "Refuses /Flash, /Temp, disk images, empty files, existing names unless overwrite. Skips dot-files, symlinks. A failed transfer can leave a truncated file";

const diskOperations: GroupedOperationConfig[] = [
  {
    op: "list_drives",
    schema: extendSchemaWithOp(
      "list_drives",
      ensureDescriptor(storageDescriptorIndex, "drives_list").inputSchema,
      { description: "List drive slots and mounted images." },
    ),
    handler: async (rawArgs, ctx) => invokeModuleTool(storageModule, "drives_list", rawArgs, ctx),
  },
  {
    op: "mount",
    schema: extendSchemaWithOp(
      "mount",
      diskMountArgsSchema.jsonSchema as JsonSchema,
      { description: "Mount disk. VICE readonly protects drive 8, later mounts too, until readwrite." },
    ),
    handler: async (rawArgs, ctx) => {
      const { [OPERATION_DISCRIMINATOR]: _ignored, ...rest } = rawArgs;
      const { verify, type, attachmentMode, location, driveMode, waitForLoad, powerOnIfNeeded, resetAfterMount, maxRetries, retryDelayMs, ...parsed } = diskMountArgsSchema.parse(rest);
      const typedType = type as DiskTypeOverride | undefined;
      const typedAttachment = attachmentMode as DiskAttachmentMode | undefined;
      const typedDriveMode = driveMode as DriveMode | undefined;

      if (verify) {
        if (location === "host") {
          throw new ToolValidationError("location host is not applied by the verified mount workflow; set verify to false to upload a host image", { path: "$.location" });
        }
        if (typedType || typedAttachment || waitForLoad !== undefined) {
          throw new ToolValidationError("type, attachmentMode and waitForLoad are not applied by the verified mount workflow; set verify to false to use them", {
            path: typedType ? "$.type" : typedAttachment ? "$.attachmentMode" : "$.waitForLoad",
          });
        }
        return metaModule.invoke("drive_mount_and_verify", {
          drive: parsed.drive,
          imagePath: parsed.image,
          mode: typedDriveMode,
          powerOnIfNeeded,
          resetAfterMount,
          maxRetries,
          retryDelayMs,
          verifyMount: true,
        }, ctx);
      }

      const payload: Record<string, unknown> = {
        drive: parsed.drive,
        image: parsed.image,
      };
      if (typedType) {
        payload.type = typedType;
      }
      if (typedAttachment) {
        payload.mode = typedAttachment;
      }
      if (location) {
        payload.location = location;
      }
      if (waitForLoad !== undefined) {
        payload.waitForLoad = waitForLoad;
      }

      if (!typedDriveMode) return storageModule.invoke("drive_mount", payload, ctx);
      const modeResult = await storageModule.invoke("drive_mode", { drive: parsed.drive, mode: typedDriveMode }, ctx);
      if (modeResult.isError) return modeResult;
      const mounted = await storageModule.invoke("drive_mount", payload, ctx);
      return mounted.isError ? mounted : { ...mounted, metadata: { ...(mounted.metadata ?? {}), driveMode: typedDriveMode } };
    },
  },
  {
    op: "unmount",
    schema: extendSchemaWithOp(
      "unmount",
      ensureDescriptor(storageDescriptorIndex, "drive_remove").inputSchema,
      { description: "Unmount the image from a drive slot." },
    ),
    handler: async (rawArgs, ctx) => invokeModuleTool(storageModule, "drive_remove", rawArgs, ctx),
  },
  {
    op: "file_info",
    schema: extendSchemaWithOp(
      "file_info",
      ensureDescriptor(storageDescriptorIndex, "file_info").inputSchema,
      { description: "Inspect a file on the Ultimate filesystem." },
    ),
    handler: async (rawArgs, ctx) => invokeModuleTool(storageModule, "file_info", rawArgs, ctx),
  },
  {
    op: "create_image",
    schema: extendSchemaWithOp(
      "create_image",
      createImageArgsSchema.jsonSchema as JsonSchema,
      { description: "Create a blank disk image. Fails if the file already exists." },
    ),
    handler: async (rawArgs, ctx) => {
      const { [OPERATION_DISCRIMINATOR]: _ignored, ...rest } = rawArgs;
      const parsed = createImageArgsSchema.parse(rest);
      const format = parsed.format as DiskImageFormat;
      const { path, diskname, tracks } = parsed;

      switch (format) {
        case "d64":
          if (tracks !== undefined && (tracks < 35 || tracks > 41)) {
            throw new ToolValidationError("D64 images support 35 to 41 tracks", {
              path: "$.tracks",
              details: { minimum: 35, maximum: 41, received: tracks },
            });
          }
          return storageModule.invoke("create_d64", { path, tracks, diskname }, ctx);
        case "d71":
          if (tracks !== undefined) {
            throw new ToolValidationError("tracks is not used for D71 images", {
              path: "$.tracks",
            });
          }
          return storageModule.invoke("create_d71", { path, diskname }, ctx);
        case "d81":
          if (tracks !== undefined) {
            throw new ToolValidationError("tracks is not used for D81 images", {
              path: "$.tracks",
            });
          }
          return storageModule.invoke("create_d81", { path, diskname }, ctx);
        case "dnp":
          if (tracks === undefined) {
            throw new ToolValidationError("tracks is required for DNP images", {
              path: "$.tracks",
            });
          }
          return storageModule.invoke("create_dnp", { path, tracks, diskname }, ctx);
        default:
          throw new ToolValidationError("Unsupported disk format", {
            path: "$.format",
            details: { format },
          });
      }
    },
  },
  {
    op: "build_image",
    schema: extendSchemaWithOp(
      "build_image",
      buildImageArgsSchema.jsonSchema as JsonSchema,
      { description: "Write a host .d64 from files, or blank; .crt from ROMs in bank order (8, 16 KB, more: Magic Desk); .prg from one source. Compiles .bas and .asm." },
    ),
    handler: async (rawArgs, ctx) => {
      const { [OPERATION_DISCRIMINATOR]: _ignored, ...rest } = rawArgs;
      return buildImage(rest, ctx);
    },
  },
  {
    op: "read_image",
    schema: extendSchemaWithOp(
      "read_image",
      readImageArgsSchema.jsonSchema as JsonSchema,
      { description: "Directory of a D64/D71/D81/G64/G71 on this host, or one file (name): bytes, or saved to outputPath. path defaults to the image mounted in VICE." },
    ),
    handler: async (rawArgs, ctx) => {
      const { [OPERATION_DISCRIMINATOR]: _ignored, ...rest } = rawArgs;
      return readImage(rest, ctx);
    },
  },
  {
    op: "upload",
    schema: extendSchemaWithOp("upload", uploadArgsSchema.jsonSchema as JsonSchema, { description: UPLOAD_DESCRIPTION }),
    handler: async (rawArgs, ctx) => {
      const { [OPERATION_DISCRIMINATOR]: _ignored, ...rest } = rawArgs;
      const parsed = uploadArgsSchema.parse(rest);
      const backend = await ctx.client.getActiveBackendType();
      if (backend === "vice") {
        throw new ToolUnsupportedPlatformError("c64_disk", "vice", ["c64u", "u2"], { toolName: "c64_disk", op: "upload" });
      }
      const result = await uploadToDevice({
        inputPath: parsed.inputPath,
        path: parsed.path,
        overwrite: parsed.overwrite,
        openSession: async () => {
          try {
            return await ctx.client.openFtpSession();
          } catch (error) {
            throw new ToolExecutionError(`Cannot open an FTP connection to the device: ${error instanceof Error ? error.message : String(error)}. Check that "FTP File Service" is enabled in the device network settings.`, { code: "ftp_unavailable", cause: error });
          }
        },
        signal: ctx.signal,
        onProgress: (completed, total, message) => ctx.reportProgress?.(completed, total, message),
      });
      const data = {
        success: !result.cancelled,
        destination: result.destination,
        files: result.files,
        createdFolders: result.createdFolders,
        skipped: result.skipped,
      };
      if (result.cancelled) {
        const cancelled = cancelledResult(`Upload cancelled after ${result.files.length} file(s) were stored and verified in ${result.destination}. Folders created: ${result.createdFolders.length}. A file being transferred when the call was cancelled may be incomplete on the device.`);
        return { ...cancelled, structuredContent: { type: "json", data: { ...data, cancelled: true, message: cancelled.content[0] && "text" in cancelled.content[0] ? cancelled.content[0].text : "" } } };
      }
      const replaced = result.files.filter((file) => file.replaced).length;
      return textResult(
        `Uploaded ${result.files.length} file(s) to ${result.destination}, each confirmed with SIZE`
          + `${replaced > 0 ? `; ${replaced} replaced` : ""}${result.createdFolders.length > 0 ? `; created ${result.createdFolders.length} folder(s)` : ""}`
          + `${result.skipped.length > 0 ? `; skipped ${result.skipped.length} dot-file(s) or symbolic link(s)` : ""}.`,
        data,
      );
    },
  },
  {
    op: "find_and_run",
    schema: extendSchemaWithOp(
      "find_and_run",
      ensureDescriptor(metaDescriptorIndex, "find_and_run_program_by_name").inputSchema,
      { description: "Find a PRG/CRT by name substring and run the first match." },
    ),
    handler: async (rawArgs, ctx) => invokeModuleTool(metaModule, "find_and_run_program_by_name", rawArgs, ctx),
  },
  {
    op: "find_paths",
    schema: extendSchemaWithOp(
      "find_paths",
      ensureDescriptor(metaDescriptorIndex, "find_paths_by_name").inputSchema,
      { description: "Find Ultimate storage paths containing a name substring; runs nothing." },
    ),
    handler: async (rawArgs, ctx) => invokeModuleTool(metaModule, "find_paths_by_name", rawArgs, ctx),
  },
];

const diskOperationHandlers = createOperationHandlers(diskOperations);

export const diskModuleGroup = defineToolModule({
  domain: "storage",
  summary: "Grouped disk image management, mounting, and discovery tools.",
  supportedPlatforms: ["c64u", "u2", "vice"],
  resources: ["c64://guide/bootstrap"],
  prompts: ["drive-manager"],
  defaultTags: ["storage", "drive"],
  workflowHints: [
    "Summarise drive state before and after mounts so the user can confirm hardware changes.",
    "Call out when verification retries succeed or fail so follow-up actions are clear.",
  ],
  tools: [
    {
      name: "c64_disk",
      description: "Grouped entry point for disk mounts, listings, image creation, and program discovery.",
      summary: "Mount or unmount images, create new disks, list drives, and find programs from one tool.",
      inputSchema: discriminatedUnionSchema({
        description: "Disk operations.",
        variants: diskOperations.map((operation) => operation.schema),
      }),
      operationEffects: {
        list_drives: "read", mount: "write", unmount: "write", file_info: "read",
        create_image: "destructive", build_image: "write", read_image: "read", upload: "destructive", find_and_run: "write", find_paths: "read",
      },
      effectOf: (op, args) => (op === "read_image" && (args as { outputPath?: unknown }).outputPath !== undefined ? "write" : undefined),
      tags: ["storage", "drive", "grouped"],
      // The VICE Binary Monitor has no command to detach a disk image, so unmount is Ultimate-only.
      operationPlatforms: { unmount: ["c64u", "u2"], file_info: ["c64u", "u2"], create_image: ["c64u", "u2"], upload: ["c64u", "u2"], find_and_run: ["c64u", "u2"], find_paths: ["c64u", "u2"] },
      unsupportedPlatformAdvice: (op, platform) => op === "create_image" && platform === "vice"
        ? "On VICE, use build_image: it writes a D64 file on this host, which mount accepts."
        : undefined,
      operationToolNames: {
        unmount: "drive_remove",
        file_info: "file_info",
        create_image: "create_image",
        find_and_run: "find_and_run_program_by_name",
        find_paths: "find_paths_by_name",
      },
      examples: [
        {
          name: "Upload a folder",
          description: "Copy a host folder to a USB drive on the device",
          arguments: { op: "upload", inputPath: "./build/demo", path: "/USB2/Demos" },
        },
        {
          name: "Mount image with verification",
          description: "Power on drive8, mount image, and verify",
          arguments: { op: "mount", drive: "drive8", image: "/tmp/demo.d64", verify: true },
        },
        {
          name: "Create D81",
          description: "Create blank D81 image",
          arguments: { op: "create_image", format: "d81", path: "/tmp/new.d81" },
        },
        {
          name: "List drives",
          description: "Fetch drive status",
          arguments: { op: "list_drives" },
        },
      ],
      execute: createOperationDispatcher<GenericOperationMap>(
        "c64_disk",
        diskOperationHandlers,
      ),
    },
  ],
});
