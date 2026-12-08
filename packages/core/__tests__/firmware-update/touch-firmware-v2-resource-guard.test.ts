import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { EDeviceType, EFirmwareType, HardwareErrorCode } from '@onekeyfe/hd-shared';

import FirmwareUpdateV2, {
  extractTouchFirmwareVersionFromBinary,
  extractTouchFirmwareVersionFromSource,
} from '../../src/api/FirmwareUpdateV2';
import DeviceUpdateBootloader from '../../src/api/device/DeviceUpdateBootloader';
import { openFirmwareByteSource } from '../../src/api/firmware/FirmwareArtifactSource';
import { registerFirmwareUpdateHostBinding } from '../../src/api/firmware/FirmwareHostBinding';
import { buildFirmwareUpdatePlan } from '../../src/api/firmware/FirmwareUpdatePlan';
import { prepareFirmwareUpdatePlan } from '../../src/api/firmware/FirmwareUpdatePreparedPlan';
import * as getBinaryModule from '../../src/api/firmware/getBinary';
import * as uploadFirmwareModule from '../../src/api/firmware/uploadFirmware';
import { DataManager } from '../../src/data-manager';

import type { Features } from '../../src/types';

jest.mock('../../src/data/config', () => ({
  getSDKVersion: () => '1.0.0',
  DEFAULT_DOMAIN: 'https://jssdk.onekey.so/1.0.0/',
}));

const buildTouchSignedBinary = (major: number, minor: number, patch: number): ArrayBuffer => {
  const vendorHeaderLen = 64;
  const bytes = new Uint8Array(vendorHeaderLen + 64);
  // 'OKTV'
  bytes.set([0x4f, 0x4b, 0x54, 0x56], 0);
  new DataView(bytes.buffer).setUint32(4, vendorHeaderLen, true);
  // 'OKTF'
  bytes.set([0x4f, 0x4b, 0x54, 0x46], vendorHeaderLen);
  bytes[vendorHeaderLen + 24] = major;
  bytes[vendorHeaderLen + 25] = minor;
  bytes[vendorHeaderLen + 26] = patch;
  return bytes.buffer;
};

const buildTouchBootloaderBinary = (headerLen = 32, codeLen = 64): ArrayBuffer => {
  const bytes = new Uint8Array(headerLen + codeLen);
  // 'OKTB'
  bytes.set([0x4f, 0x4b, 0x54, 0x42], 0);
  const view = new DataView(bytes.buffer);
  view.setUint32(4, headerLen, true);
  view.setUint32(8, 0, true);
  view.setUint32(12, codeLen, true);
  return bytes.buffer;
};

describe('Touch FirmwareUpdateV2 migration guard & resource selection', () => {
  const originalTouchMap = DataManager.deviceMap.touch;

  beforeEach(() => {
    DataManager.deviceMap.touch = {
      firmware: [
        {
          required: false,
          version: [3, 4, 0],
          url: 'https://example.com/touch-3.4.0.bin',
          resource: '',
          fullResource: 'https://example.com/res-3.4.0.zip',
          fingerprint: '',
          changelog: { 'zh-CN': '', 'en-US': '' },
        },
      ],
      'firmware-v2': [
        {
          required: false,
          version: [4, 0, 0],
          url: 'https://example.com/touch-4.0.0.bin',
          resource: '',
          fullResource: 'https://example.com/res-4.0.0.zip',
          fullResourceRange: ['3.5.0', '4.0.0'],
          fingerprint: '',
          changelog: { 'zh-CN': '', 'en-US': '' },
        },
      ],
      'firmware-v4': [
        {
          required: false,
          version: [4, 7, 0],
          url: 'https://example.com/touch-4.7.0.bin',
          resource: 'https://example.com/res-4.0.0-4.7.0.zip',
          fullResource: 'https://example.com/res-4.7.0.zip',
          fullResourceRange: ['3.5.0', '4.0.0'],
          fingerprint: '',
          changelog: { 'zh-CN': '', 'en-US': '' },
        },
      ],
      'firmware-v6': [
        {
          required: false,
          version: [4, 11, 0],
          url: 'https://example.com/touch-4.11.0.bin',
          resource: 'https://example.com/res-4.0.0-4.11.0.zip',
          fullResource: 'https://example.com/res-4.11.0.zip',
          fullResourceRange: ['3.5.0', '4.0.0'],
          fingerprint: '',
          changelog: { 'zh-CN': '', 'en-US': '' },
        },
      ],
      'firmware-v8': [
        {
          required: false,
          version: [4, 12, 0],
          url: 'https://example.com/touch-4.12.0.bin',
          resource: 'https://example.com/res-4.0.0-4.12.0.zip',
          fullResource: 'https://example.com/res-4.12.0.zip',
          fullResourceRange: ['3.5.0', '4.0.0'],
          fingerprint: '',
          changelog: { 'zh-CN': '', 'en-US': '' },
        },
      ],
      ble: [],
    } as any;
  });

  afterEach(() => {
    DataManager.deviceMap.touch = originalTouchMap;
  });

  const createMethod = ({
    features,
    isBootloader = false,
    currentVersion,
    payload,
  }: {
    features: Features;
    isBootloader?: boolean;
    currentVersion: string;
    payload: Record<string, unknown>;
  }) => {
    const method = new FirmwareUpdateV2({
      id: 1,
      payload: {
        method: 'firmwareUpdateV2',
        updateType: 'firmware',
        ...payload,
      },
    });
    method.init();
    (method as any).device = {
      features,
      isBootloader: () => isBootloader,
      getCurrentDeviceType: () => EDeviceType.Touch,
      getCurrentFirmwareVersionString: () => currentVersion,
      toMessageObject: jest.fn(() => ({})),
    };
    return method;
  };

  test('extractTouchFirmwareVersionFromBinary parses OKTV + OKTF Touch headers', () => {
    expect(extractTouchFirmwareVersionFromBinary(buildTouchSignedBinary(3, 4, 0))).toBe('3.4.0');
    expect(extractTouchFirmwareVersionFromBinary(buildTouchSignedBinary(4, 0, 0))).toBe('4.0.0');
    expect(extractTouchFirmwareVersionFromBinary(buildTouchSignedBinary(4, 12, 0))).toBe('4.12.0');
    expect(extractTouchFirmwareVersionFromBinary(new Uint8Array([1, 2, 3, 4]))).toBeUndefined();
  });

  test('blocks online web upgrade (explicit version or default release) from Touch 3.4.0 to 4.x', () => {
    const features = {
      deviceType: EDeviceType.Touch,
      onekey_version: '3.4.0',
    } as Features;

    const explicitMethod = createMethod({
      features,
      currentVersion: '3.4.0',
      payload: { platform: 'web', version: [4, 12, 0] },
    });
    expect(() =>
      explicitMethod.checkVersionForCopyTouchResource(features, EFirmwareType.Universal)
    ).toThrow(expect.objectContaining({ errorCode: HardwareErrorCode.UseDesktopToUpdateFirmware }));

    // Default release call (neither version nor binary supplied) must also enforce fullResourceRange.
    const defaultReleaseMethod = createMethod({
      features,
      currentVersion: '3.4.0',
      payload: { platform: 'web' },
    });
    expect(() =>
      defaultReleaseMethod.checkVersionForCopyTouchResource(features, EFirmwareType.Universal)
    ).toThrow(expect.objectContaining({ errorCode: HardwareErrorCode.UseDesktopToUpdateFirmware }));
  });

  test('blocks Local File binary-only 4.x migration on Touch 3.4.0 while allowing 3.4.0 reinstall and 4.x->4.x local installs', () => {
    const touch340 = {
      deviceType: EDeviceType.Touch,
      onekey_version: '3.4.0',
    } as Features;

    const localMigrationMethod = createMethod({
      features: touch340,
      currentVersion: '3.4.0',
      payload: { platform: 'web', binary: buildTouchSignedBinary(4, 10, 0) },
    });
    expect(() =>
      localMigrationMethod.checkVersionForCopyTouchResource(touch340, EFirmwareType.Universal)
    ).toThrow(expect.objectContaining({ errorCode: HardwareErrorCode.UseDesktopToUpdateFirmware }));

    // Reinstalling 3.4.0 (< fullResourceRange[1]) is allowed.
    const localReinstallMethod = createMethod({
      features: touch340,
      currentVersion: '3.4.0',
      payload: { platform: 'web', binary: buildTouchSignedBinary(3, 4, 0) },
    });
    expect(() =>
      localReinstallMethod.checkVersionForCopyTouchResource(touch340, EFirmwareType.Universal)
    ).not.toThrow();

    // Upgrading 4.0.0 -> 4.10.0 locally is allowed because compatible resources are established.
    const touch400 = {
      deviceType: EDeviceType.Touch,
      onekey_version: '4.0.0',
    } as Features;
    const local4xMethod = createMethod({
      features: touch400,
      currentVersion: '4.0.0',
      payload: { platform: 'web', binary: buildTouchSignedBinary(4, 10, 0) },
    });
    expect(() =>
      local4xMethod.checkVersionForCopyTouchResource(touch400, EFirmwareType.Universal)
    ).not.toThrow();

    // Must not pull an older 4.7.0 diff archive when installing 4.10.0 locally on 3.4.0.
    expect(
      DataManager.getSysResourcesLatestRelease({
        features: touch340,
        firmwareType: EFirmwareType.Universal,
        targetVersion: '4.10.0',
      })
    ).toBeUndefined();

    // Must not pull the 4.0.0 -> 4.12.0 incremental diff archive onto a 3.4.0 device.
    expect(
      DataManager.getSysResourcesLatestRelease({
        features: touch340,
        firmwareType: EFirmwareType.Universal,
        targetVersion: '4.12.0',
      })
    ).toBeUndefined();

    // Must not pull 4.12.0 diff archive when reinstalling 3.4.0.
    expect(
      DataManager.getSysResourcesLatestRelease({
        features: touch340,
        firmwareType: EFirmwareType.Universal,
        targetVersion: '3.4.0',
      })
    ).toBeUndefined();
  });

  test('routes Touch firmwareUpdateV2(isUpdateBootloader: true) through DeviceUpdateBootloader and respects forcedUpdateRes', async () => {
    const touch340 = {
      deviceType: EDeviceType.Touch,
      onekey_version: '3.4.0',
    } as Features;

    const uploadSpy = jest.spyOn(uploadFirmwareModule, 'uploadFirmwareFromSource');
    const updateBootloaderSpy = jest
      .spyOn(DeviceUpdateBootloader.prototype, 'updateTouchBootloader')
      .mockResolvedValue(true);

    try {
      // Touch 3.4.0 normal mode must be rejected by DeviceUpdateBootloader before any write.
      const touch340Method = createMethod({
        features: touch340,
        currentVersion: '3.4.0',
        payload: { platform: 'web', isUpdateBootloader: true },
      });
      (touch340Method as any).device.isProtocolV2 = () => false;
      (touch340Method as any).device.getCurrentFirmwareType = () => EFirmwareType.Universal;
      (touch340Method as any).postMessage = jest.fn();

      await expect(touch340Method.run()).rejects.toMatchObject({
        errorCode: HardwareErrorCode.RuntimeError,
      });
      expect(uploadSpy).not.toHaveBeenCalled();
      expect(updateBootloaderSpy).not.toHaveBeenCalled();

      // Touch 4.1.0 normal mode with isUpdateBootloader + forcedUpdateRes validates the
      // bootloader image before refreshing UI resources, delegates to updateTouchBootloader,
      // and returns a PROTO.Success payload.
      const touch410 = {
        deviceType: EDeviceType.Touch,
        onekey_version: '4.1.0',
      } as Features;
      (DataManager.deviceMap.touch as any)['firmware-v8'][0].bootloaderResource =
        'https://example.com/touch-bootloader-2.5.0.bin';
      const validBootloaderBinary = buildTouchBootloaderBinary();
      const callOrder: string[] = [];
      const getSysResourceBinarySpy = jest
        .spyOn(getBinaryModule, 'getSysResourceBinary')
        .mockImplementation((url: string) => {
          callOrder.push(`download:${url}`);
          if (url.endsWith('.bin')) {
            return Promise.resolve({ binary: validBootloaderBinary } as any);
          }
          return Promise.resolve({ binary: new ArrayBuffer(16) } as any);
        });
      const updateResourcesSpy = jest
        .spyOn(uploadFirmwareModule, 'updateResources')
        .mockImplementation(() => {
          callOrder.push('updateResources');
          return Promise.resolve(true as any);
        });

      const touch410Method = createMethod({
        features: touch410,
        currentVersion: '4.1.0',
        payload: {
          platform: 'web',
          isUpdateBootloader: true,
          forcedUpdateRes: true,
        },
      });
      (touch410Method as any).device.isProtocolV2 = () => false;
      (touch410Method as any).device.getCurrentFirmwareType = () => EFirmwareType.Universal;
      (touch410Method as any).device.getCommands = () => ({ typedCall: jest.fn() });
      (touch410Method as any).postMessage = jest.fn();

      await expect(touch410Method.run()).resolves.toEqual({ message: 'Bootloader updated' });
      expect(callOrder).toEqual([
        'download:https://example.com/touch-bootloader-2.5.0.bin',
        'download:https://example.com/res-4.0.0-4.12.0.zip',
        'updateResources',
      ]);
      expect(updateResourcesSpy).toHaveBeenCalledTimes(1);
      expect(updateBootloaderSpy).toHaveBeenCalledTimes(1);
      expect(updateBootloaderSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          binary: validBootloaderBinary,
        })
      );
      expect(uploadSpy).not.toHaveBeenCalled();

      // A rejected bootloader image must NOT rewrite device UI resources first.
      updateResourcesSpy.mockClear();
      updateBootloaderSpy.mockClear();
      const invalidBootloaderMethod = createMethod({
        features: touch410,
        currentVersion: '4.1.0',
        payload: {
          platform: 'web',
          isUpdateBootloader: true,
          forcedUpdateRes: true,
          binary: new Uint8Array(8).buffer,
        },
      });
      (invalidBootloaderMethod as any).device.isProtocolV2 = () => false;
      (invalidBootloaderMethod as any).device.getCurrentFirmwareType = () =>
        EFirmwareType.Universal;
      (invalidBootloaderMethod as any).device.getCommands = () => ({ typedCall: jest.fn() });
      (invalidBootloaderMethod as any).postMessage = jest.fn();

      await expect(invalidBootloaderMethod.run()).rejects.toMatchObject({
        errorCode: HardwareErrorCode.CheckDownloadFileError,
      });
      expect(updateResourcesSpy).not.toHaveBeenCalled();
      expect(updateBootloaderSpy).not.toHaveBeenCalled();

      getSysResourceBinarySpy.mockRestore();
      updateResourcesSpy.mockRestore();
    } finally {
      uploadSpy.mockRestore();
      updateBootloaderSpy.mockRestore();
    }
  });

  test('blocks Touch 4.x migration in bootloader mode and legacy desktop without a prepared full resource archive', () => {
    const erasedFeatures = {
      deviceType: EDeviceType.Touch,
      bootloader_mode: true,
      firmware_present: false,
    } as Features;

    const erasedRecoveryMethod = createMethod({
      features: erasedFeatures,
      isBootloader: true,
      currentVersion: '0.0.0',
      payload: { platform: 'web', version: [4, 12, 0] },
    });
    expect(() =>
      erasedRecoveryMethod.checkVersionForCopyTouchResource(erasedFeatures, EFirmwareType.Universal)
    ).toThrow(expect.objectContaining({ errorCode: HardwareErrorCode.UseDesktopToUpdateFirmware }));

    const presentUnknownFeatures = {
      deviceType: EDeviceType.Touch,
      bootloader_mode: true,
      firmware_present: true,
    } as Features;

    const presentUnknownMethod = createMethod({
      features: presentUnknownFeatures,
      isBootloader: true,
      currentVersion: '0.0.0',
      payload: { platform: 'web', version: [4, 12, 0] },
    });
    expect(() =>
      presentUnknownMethod.checkVersionForCopyTouchResource(
        presentUnknownFeatures,
        EFirmwareType.Universal
      )
    ).toThrow(expect.objectContaining({ errorCode: HardwareErrorCode.UseDesktopToUpdateFirmware }));

    // Legacy desktop without a prepared full-resource plan also cannot prove compatible resources.
    const touch340 = {
      deviceType: EDeviceType.Touch,
      onekey_version: '3.4.0',
    } as Features;
    const legacyDesktopMethod = createMethod({
      features: touch340,
      currentVersion: '3.4.0',
      payload: { platform: 'desktop', version: [4, 12, 0] },
    });
    expect(() =>
      legacyDesktopMethod.checkVersionForCopyTouchResource(touch340, EFirmwareType.Universal)
    ).toThrow(expect.objectContaining({ errorCode: HardwareErrorCode.UseDesktopToUpdateFirmware }));

    // Desktop prepared plan with full resource target in application mode is allowed.
    const preparedDesktopMethod = createMethod({
      features: touch340,
      currentVersion: '3.4.0',
      payload: { platform: 'desktop', version: [4, 12, 0] },
    });
    (preparedDesktopMethod as any).params.preparedPlan = {
      targetsToUpdate: ['resource', 'firmware'],
      artifacts: [
        {
          target: 'resource',
          logicalName: 'full-resource',
          artifact: {
            artifactRef: 'ref-full',
            size: 4096,
            sha256: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          },
        },
      ],
    };
    expect(() =>
      preparedDesktopMethod.checkVersionForCopyTouchResource(touch340, EFirmwareType.Universal)
    ).not.toThrow();

    // Desktop prepared plan carrying an incremental resource ZIP (no logicalName: 'full-resource')
    // must be rejected even when fullResourceFingerprint is absent from release metadata.
    (preparedDesktopMethod as any).params.preparedPlan = {
      targetsToUpdate: ['resource', 'firmware'],
      artifacts: [
        {
          target: 'resource',
          artifact: {
            artifactRef: 'ref-incremental',
            size: 1024,
            sha256: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
          },
        },
      ],
    };
    expect(() =>
      preparedDesktopMethod.checkVersionForCopyTouchResource(touch340, EFirmwareType.Universal)
    ).toThrow(expect.objectContaining({ errorCode: HardwareErrorCode.UseDesktopToUpdateFirmware }));

    // Restore full-resource artifact for subsequent checks.
    (preparedDesktopMethod as any).params.preparedPlan = {
      targetsToUpdate: ['resource', 'firmware'],
      artifacts: [
        {
          target: 'resource',
          logicalName: 'full-resource',
          artifact: {
            artifactRef: 'ref-full',
            size: 4096,
            sha256: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          },
        },
      ],
    };

    // Desktop prepared plan must be rejected when the release omits fullResource
    // (planner must also refuse to fall back to the incremental resource ZIP).
    const originalFullResource = (DataManager.deviceMap.touch as any)['firmware-v8'][0]
      .fullResource;
    (DataManager.deviceMap.touch as any)['firmware-v8'][0].fullResource = undefined;
    expect(() =>
      preparedDesktopMethod.checkVersionForCopyTouchResource(touch340, EFirmwareType.Universal)
    ).toThrow(expect.objectContaining({ errorCode: HardwareErrorCode.UseDesktopToUpdateFirmware }));

    expect(() =>
      buildFirmwareUpdatePlan({
        features: {
          ...touch340,
          device_id: 'TOUCH-ID-1',
          onekey_serial_no: 'T123456789',
        } as Features,
        firmwareType: EFirmwareType.Universal,
        platform: 'desktop',
        firmware: {
          status: 'outdated',
          release: {
            url: 'https://example.com/touch-4.12.0.bin',
            version: [4, 12, 0],
            resource: 'https://example.com/res-4.0.0-4.12.0.zip',
            fullResourceRange: ['3.5.0', '4.0.0'],
          },
        },
        ble: { status: 'valid' },
      })
    ).toThrow(expect.objectContaining({ errorCode: HardwareErrorCode.RuntimeError }));
    (DataManager.deviceMap.touch as any)['firmware-v8'][0].fullResource = originalFullResource;

    // Desktop prepared plan with a resource artifact that does not match fullResourceFingerprint
    // (e.g., an incremental ZIP) must also be rejected.
    (DataManager.deviceMap.touch as any)['firmware-v8'][0].fullResourceFingerprint =
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    (preparedDesktopMethod as any).params.preparedPlan = {
      targetsToUpdate: ['resource', 'firmware'],
      artifacts: [
        {
          target: 'resource',
          logicalName: 'full-resource',
          artifact: {
            artifactRef: 'ref-incremental',
            size: 1024,
            sha256: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
          },
        },
      ],
    };
    expect(() =>
      preparedDesktopMethod.checkVersionForCopyTouchResource(touch340, EFirmwareType.Universal)
    ).toThrow(expect.objectContaining({ errorCode: HardwareErrorCode.UseDesktopToUpdateFirmware }));

    (preparedDesktopMethod as any).params.preparedPlan.artifacts[0].artifact.sha256 =
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    expect(() =>
      preparedDesktopMethod.checkVersionForCopyTouchResource(touch340, EFirmwareType.Universal)
    ).not.toThrow();
  });

  test('rejects malformed fullResourceRange in both migration guard and incremental resource selector', () => {
    (DataManager.deviceMap.touch as any)['firmware-v8'][0].fullResourceRange = [
      'not-a-semver',
      '4.0.0',
    ];
    const touch340 = {
      deviceType: EDeviceType.Touch,
      onekey_version: '3.4.0',
    } as Features;

    const method = createMethod({
      features: touch340,
      currentVersion: '3.4.0',
      payload: { platform: 'web', version: [4, 12, 0] },
    });
    expect(() =>
      method.checkVersionForCopyTouchResource(touch340, EFirmwareType.Universal)
    ).toThrow(expect.objectContaining({ errorCode: HardwareErrorCode.RuntimeError }));

    expect(
      DataManager.getSysResourcesLatestRelease({
        features: touch340,
        firmwareType: EFirmwareType.Universal,
        targetVersion: '4.12.0',
      })
    ).toBeUndefined();
  });

  test('resolves matching resource archive from sibling Touch fields for older releases like 4.11.0', () => {
    const touch400Features = {
      deviceType: EDeviceType.Touch,
      onekey_version: '4.0.0',
    } as Features;

    expect(
      DataManager.getSysResourcesLatestRelease({
        features: touch400Features,
        firmwareType: EFirmwareType.Universal,
        targetVersion: '4.11.0',
      })
    ).toBe('https://example.com/res-4.0.0-4.11.0.zip');

    expect(
      DataManager.getSysResourcesLatestRelease({
        features: touch400Features,
        firmwareType: EFirmwareType.Universal,
        targetVersion: '4.12.0',
      })
    ).toBe('https://example.com/res-4.0.0-4.12.0.zip');
  });

  test('preserves OneKey Pro bootloader recovery (0.0.0) and exact-version sibling resource resolution', () => {
    const originalProMap = DataManager.deviceMap.pro;
    try {
      DataManager.deviceMap.pro = {
        'firmware-v6': [
          {
            required: false,
            version: [4, 14, 0],
            url: 'https://example.com/pro-4.14.0.bin',
            resource: 'https://example.com/res-4.8.0-4.14.0.zip',
            fullResourceRange: ['3.5.0', '4.0.0'],
            fingerprint: '',
            changelog: { 'zh-CN': '', 'en-US': '' },
          },
        ],
        'firmware-v8': [
          {
            required: false,
            version: [4, 21, 0],
            url: 'https://example.com/pro-4.21.0.bin',
            resource: 'https://example.com/res-4.8.0-4.19.0.zip',
            fullResourceRange: ['3.5.0', '4.0.0'],
            fingerprint: '',
            changelog: { 'zh-CN': '', 'en-US': '' },
          },
          {
            required: true,
            version: [4, 9, 1],
            url: 'https://example.com/pro-4.9.1.bin',
            resource: 'https://example.com/resource-4.8.0-4.9.1.zip',
            fingerprint: '',
            changelog: { 'zh-CN': '', 'en-US': '' },
          },
        ],
        ble: [],
      } as any;

      // Pro bootloader recovery (0.0.0) must still resolve its latest UI resource archive.
      expect(
        DataManager.getSysResourcesLatestRelease({
          features: {
            deviceType: EDeviceType.Pro,
            bootloader_mode: true,
            firmware_present: false,
          } as Features,
          forcedUpdateRes: true,
          firmwareType: EFirmwareType.Universal,
        })
      ).toBe('https://example.com/res-4.8.0-4.19.0.zip');

      // Multi-entry firmware-v8 (4.21.0 + 4.9.1) must not prematurely match 4.9.1 when targeting 4.14.0.
      expect(
        DataManager.getSysResourcesLatestRelease({
          features: {
            deviceType: EDeviceType.Pro,
            onekey_version: '4.8.0',
          } as Features,
          firmwareType: EFirmwareType.Universal,
          targetVersion: '4.14.0',
        })
      ).toBe('https://example.com/res-4.8.0-4.14.0.zip');
    } finally {
      DataManager.deviceMap.pro = originalProMap;
    }
  });

  test('checks prepared Touch firmware image version before first device write even if release metadata refreshed', async () => {
    const signed412Binary = buildTouchSignedBinary(4, 12, 0);
    const source = await openFirmwareByteSource({ binary: signed412Binary });
    if (!source) {
      throw new Error('expected firmware byte source');
    }
    await expect(extractTouchFirmwareVersionFromSource(source)).resolves.toBe('4.12.0');
    await source.close();

    const firmwareBytes = new Uint8Array(signed412Binary);
    const firmwareSha256 = bytesToHex(sha256(firmwareBytes));
    const touch340 = {
      deviceType: EDeviceType.Touch,
      onekey_version: '3.4.0',
      device_id: 'TOUCH-ID-REFRESH',
      onekey_serial_no: 'T987654321',
    } as Features;

    // Build a desktop prepared plan without a resource target (e.g. planned before
    // fullResourceRange metadata was populated) carrying the signed 4.12.0 firmware.
    const plan = buildFirmwareUpdatePlan({
      features: touch340,
      firmwareType: EFirmwareType.Universal,
      platform: 'desktop',
      firmware: {
        status: 'outdated',
        release: {
          url: 'https://example.com/touch-4.12.0.bin',
          expectedSize: firmwareBytes.byteLength,
          fingerprint: firmwareSha256,
          version: [4, 12, 0],
        },
      },
      ble: { status: 'valid' },
    });
    expect(plan.targetsToUpdate).toEqual(['firmware']);

    const preparedPlan = prepareFirmwareUpdatePlan({
      plan,
      leaseRef: 'lease-touch-refresh-test',
      artifacts: [
        {
          artifactId: 'firmware',
          artifact: {
            artifactRef: 'ref-touch-4.12.0',
            size: firmwareBytes.byteLength,
            sha256: firmwareSha256,
          },
        },
      ],
    });

    const hostBindingGeneration = registerFirmwareUpdateHostBinding({
      preparedPlanDigest: preparedPlan.preparedPlanDigest,
      artifactReader: {
        open: () => Promise.resolve({ readerId: 'r1', size: firmwareBytes.byteLength }),
        read: ({ offset, length }) => {
          const slice = firmwareBytes.slice(offset, offset + length);
          return Promise.resolve({
            data: slice.buffer,
            bytesRead: slice.byteLength,
            eof: offset + slice.byteLength >= firmwareBytes.byteLength,
          });
        },
        close: () => Promise.resolve(),
      },
    });

    // Simulate DataManager refreshing to a default release without fullResourceRange.
    DataManager.deviceMap.touch = {
      firmware: [
        {
          required: false,
          version: [3, 4, 0],
          url: 'https://example.com/touch-3.4.0.bin',
          resource: '',
          fingerprint: '',
          changelog: { 'zh-CN': '', 'en-US': '' },
        },
      ],
      ble: [],
    } as any;

    const typedCall = jest.fn();
    const uploadSpy = jest.spyOn(uploadFirmwareModule, 'uploadFirmwareFromSource');
    try {
      const method = new FirmwareUpdateV2({
        id: 1,
        payload: {
          method: 'firmwareUpdateV2',
          platform: 'desktop',
          updateType: 'firmware',
          preparedPlan,
          hostBindingGeneration,
        },
      });
      method.init();
      (method as any).device = {
        features: touch340,
        commands: { typedCall, checkDisposed: jest.fn(), disposed: false },
        getCommands: () => ({ typedCall, checkDisposed: jest.fn(), disposed: false }),
        isBootloader: () => false,
        isProtocolV2: () => false,
        getCurrentDeviceType: () => EDeviceType.Touch,
        getCurrentFirmwareType: () => EFirmwareType.Universal,
        getCurrentFirmwareVersionString: () => '3.4.0',
        getCurrentBootloaderVersionString: () => '2.5.0',
        getCurrentSerialNo: () => 'T987654321',
        acquire: jest.fn(),
        toMessageObject: jest.fn(() => ({})),
      };
      (method as any).postMessage = jest.fn();

      await expect(method.run()).rejects.toMatchObject({
        errorCode: HardwareErrorCode.UseDesktopToUpdateFirmware,
      });
      expect(typedCall).not.toHaveBeenCalled();
      expect(uploadSpy).not.toHaveBeenCalled();
    } finally {
      uploadSpy.mockRestore();
    }
  });
});
