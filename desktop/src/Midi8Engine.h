#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

@interface Midi8Engine : NSObject
- (NSDictionary *)catalog;
- (nullable NSDictionary *)generate:(NSDictionary *)options error:(NSError **)error;
- (nullable NSData *)midiForProject:(NSDictionary *)project error:(NSError **)error;
@end

NS_ASSUME_NONNULL_END
