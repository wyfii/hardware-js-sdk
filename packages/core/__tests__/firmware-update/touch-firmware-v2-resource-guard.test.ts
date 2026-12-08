import { EDeviceType, EFirmwareType, HardwareErrorCode } from '@onekeyfe/hd-shared';

import FirmwareUpdateV2, {
  extractTouchFirmwareVersionFromBinary,
} from '../../src/api/FirmwareUpdateV2';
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

  test('allows Local File binary-only web install after Board Mode resource migration without overwriting with older diff archive', () => {
    const features = {
      deviceType: EDeviceType.Touch,
      onekey_version: '3.4.0',
    } as Features;

    const localFileMethod = createMethod({
      features,
      currentVersion: '3.4.0',
      payload: { platform: 'web', binary: buildTouchSignedBinary(4, 10, 0) },
    });
    expect(() =>
      localFileMethod.checkVersionForCopyTouchResource(features, EFirmwareType.Universal)
    ).not.toThrow();

    // Must not pull an older 4.7.0 diff archive when installing 4.10.0 locally.
    expect(
      DataManager.getSysResourcesLatestRelease({
        features,
        firmwareType: EFirmwareType.Universal,
        targetVersion: '4.10.0',
      })
    ).toBeUndefined();

    // Must not pull the 4.0.0 -> 4.12.0 incremental diff archive onto a 3.4.0 device.
    expect(
      DataManager.getSysResourcesLatestRelease({
        features,
        firmwareType: EFirmwareType.Universal,
        targetVersion: '4.12.0',
      })
    ).toBeUndefined();

    // Must not pull 4.12.0 diff archive when reinstalling 3.4.0.
    expect(
      DataManager.getSysResourcesLatestRelease({
        features,
        firmwareType: EFirmwareType.Universal,
        targetVersion: '3.4.0',
      })
    ).toBeUndefined();
  });

  test('does not block bootloader updates via firmwareUpdateV2(isUpdateBootloader: true) on Touch 3.4.0', () => {
    const features = {
      deviceType: EDeviceType.Touch,
      onekey_version: '3.4.0',
    } as Features;

    const bootloaderViaV2Method = createMethod({
      features,
      currentVersion: '3.4.0',
      payload: { platform: 'web', isUpdateBootloader: true },
    });
    expect(() =>
      bootloaderViaV2Method.checkVersionForCopyTouchResource(features, EFirmwareType.Universal)
    ).not.toThrow();
  });

  test('allows erased bootloader recovery (firmware_present: false) but blocks unreadable present firmware on web', () => {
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
    ).not.toThrow();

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
});
