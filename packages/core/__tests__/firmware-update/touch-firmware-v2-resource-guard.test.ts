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

describe('Touch FirmwareUpdateV2 binary-only migration guard & resource selection', () => {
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

  test('extractTouchFirmwareVersionFromBinary parses OKTV + OKTF Touch headers', () => {
    expect(extractTouchFirmwareVersionFromBinary(buildTouchSignedBinary(3, 4, 0))).toBe('3.4.0');
    expect(extractTouchFirmwareVersionFromBinary(buildTouchSignedBinary(4, 0, 0))).toBe('4.0.0');
    expect(extractTouchFirmwareVersionFromBinary(buildTouchSignedBinary(4, 12, 0))).toBe('4.12.0');
    expect(extractTouchFirmwareVersionFromBinary(new Uint8Array([1, 2, 3, 4]))).toBeUndefined();
  });

  test('blocks binary-only web upload of Touch 4.0.0 from 3.4.0 with UseDesktopToUpdateFirmware', () => {
    const features = {
      deviceType: EDeviceType.Touch,
      onekey_version: '3.4.0',
    } as Features;
    const method = new FirmwareUpdateV2({
      id: 1,
      payload: {
        method: 'firmwareUpdateV2',
        updateType: 'firmware',
        platform: 'web',
        binary: buildTouchSignedBinary(4, 0, 0),
      },
    });
    method.init();
    (method as any).device = {
      features,
      isBootloader: () => false,
      getCurrentDeviceType: () => EDeviceType.Touch,
      getCurrentFirmwareVersionString: () => '3.4.0',
    };

    expect(() =>
      method.checkVersionForCopyTouchResource(features, EFirmwareType.Universal)
    ).toThrow(
      expect.objectContaining({
        errorCode: HardwareErrorCode.UseDesktopToUpdateFirmware,
      })
    );
  });

  test('allows Touch 3.4.0 -> 4.0.0 binary upload on desktop and Touch 3.4.0 reinstall on web without 4.12.0 diff resource', () => {
    const features = {
      deviceType: EDeviceType.Touch,
      onekey_version: '3.4.0',
    } as Features;

    const desktopMethod = new FirmwareUpdateV2({
      id: 2,
      payload: {
        method: 'firmwareUpdateV2',
        updateType: 'firmware',
        platform: 'desktop',
        binary: buildTouchSignedBinary(4, 0, 0),
      },
    });
    desktopMethod.init();
    (desktopMethod as any).device = {
      features,
      isBootloader: () => false,
      getCurrentDeviceType: () => EDeviceType.Touch,
      getCurrentFirmwareVersionString: () => '3.4.0',
    };
    expect(() =>
      desktopMethod.checkVersionForCopyTouchResource(features, EFirmwareType.Universal)
    ).not.toThrow();

    const webReinstallMethod = new FirmwareUpdateV2({
      id: 3,
      payload: {
        method: 'firmwareUpdateV2',
        updateType: 'firmware',
        platform: 'web',
        binary: buildTouchSignedBinary(3, 4, 0),
      },
    });
    webReinstallMethod.init();
    (webReinstallMethod as any).device = {
      features,
      isBootloader: () => false,
      getCurrentDeviceType: () => EDeviceType.Touch,
      getCurrentFirmwareVersionString: () => '3.4.0',
    };
    expect(() =>
      webReinstallMethod.checkVersionForCopyTouchResource(features, EFirmwareType.Universal)
    ).not.toThrow();

    expect(
      DataManager.getSysResourcesLatestRelease({
        features,
        firmwareType: EFirmwareType.Universal,
        targetVersion: '3.4.0',
      })
    ).toBeUndefined();

    expect(
      DataManager.getSysResourcesLatestRelease({
        features: { deviceType: EDeviceType.Touch, onekey_version: '4.0.0' } as Features,
        firmwareType: EFirmwareType.Universal,
        targetVersion: '4.12.0',
      })
    ).toBe('https://example.com/res-4.0.0-4.12.0.zip');
  });

  test('allows web bootloader recovery when firmware version is unknown (0.0.0 / firmware_present: false)', () => {
    const bootloaderFeatures = {
      deviceType: EDeviceType.Touch,
      bootloader_mode: true,
      firmware_present: false,
    } as Features;

    const recoveryV8Method = new FirmwareUpdateV2({
      id: 4,
      payload: {
        method: 'firmwareUpdateV2',
        updateType: 'firmware',
        platform: 'web',
        version: [4, 12, 0],
      },
    });
    recoveryV8Method.init();
    (recoveryV8Method as any).device = {
      features: bootloaderFeatures,
      isBootloader: () => true,
      getCurrentDeviceType: () => EDeviceType.Touch,
      getCurrentFirmwareVersionString: () => '0.0.0',
    };
    expect(() =>
      recoveryV8Method.checkVersionForCopyTouchResource(bootloaderFeatures, EFirmwareType.Universal)
    ).not.toThrow();

    const recoveryV2Method = new FirmwareUpdateV2({
      id: 5,
      payload: {
        method: 'firmwareUpdateV2',
        updateType: 'firmware',
        platform: 'web',
        binary: buildTouchSignedBinary(4, 0, 0),
      },
    });
    recoveryV2Method.init();
    (recoveryV2Method as any).device = {
      features: bootloaderFeatures,
      isBootloader: () => true,
      getCurrentDeviceType: () => EDeviceType.Touch,
      getCurrentFirmwareVersionString: () => '0.0.0',
    };
    expect(() =>
      recoveryV2Method.checkVersionForCopyTouchResource(bootloaderFeatures, EFirmwareType.Universal)
    ).not.toThrow();
  });
});
